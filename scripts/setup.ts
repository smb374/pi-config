#!/usr/bin/env bun
// Sets up pi and codebase-memory-mcp from this repo's main branch.
// Usage: bun scripts/setup.ts [--values values.json]
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

const REPO = process.env.PI_CONFIG_REPO ?? "https://github.com/smb374/pi-config.git";
const DIR = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
// Branch this copy of setup.ts installs.
const BRANCH = "main";

const run = (cmd: string[], cwd?: string) => {
  const { exitCode } = Bun.spawnSync(cmd, {
    cwd,
    stdio: ["inherit", "inherit", "inherit"],
  });
  if (exitCode !== 0) throw new Error(`failed (${exitCode}): ${cmd.join(" ")}`);
};

// Fields come from `{{! key: description | default=value }}` comments in the template.
export function fields(template: string) {
  return [...template.matchAll(/\{\{!\s*([\w.]+):\s*(.*?)(?:\s*\|\s*default=(.*?))?\s*\}\}/g)].map(
    ([, key, desc, def]) => ({
      key,
      desc,
      def: def ?? "",
    }),
  );
}

// Renders with `bunx mustache` (not a dependency), then merges over `existing`:
// template keys win, extra keys survive, and an empty template array keeps the existing value.
export function render(template: string, view: Record<string, string>, existing: Record<string, unknown> = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "pi-setup-"));
  const esc = Object.fromEntries(Object.entries(view).map(([k, v]) => [k, JSON.stringify(v).slice(1, -1)]));
  writeFileSync(join(tmp, "view.json"), JSON.stringify(esc));
  writeFileSync(join(tmp, "t.mustache"), template);
  const p = Bun.spawnSync(["bunx", "mustache", join(tmp, "view.json"), join(tmp, "t.mustache")], { stderr: "inherit" });
  if (p.exitCode !== 0) throw new Error("mustache render failed");
  const rendered: Record<string, unknown> = JSON.parse(p.stdout.toString());
  const out = { ...existing, ...rendered };
  for (const [k, v] of Object.entries(rendered))
    if (Array.isArray(v) && v.length === 0 && existing[k] !== undefined) out[k] = existing[k];
  return out;
}

function syncRepo() {
  if (existsSync(join(DIR, ".git"))) {
    run(["git", "switch", BRANCH], DIR);
    return run(["git", "pull", "--ff-only"], DIR);
  }
  // ponytail: refuse to clone over a non-git dir (e.g. after a bare pi run); move it aside by hand.
  if (existsSync(DIR) && readdirSync(DIR).length)
    throw new Error(`${DIR} exists and is not a git clone; move it aside and rerun`);
  run(["git", "clone", "--branch", BRANCH, REPO, DIR]);
}

function writeSettings(values: Record<string, string>) {
  const template = readFileSync(join(DIR, "templates", "settings.json.mustache"), "utf8");
  const path = join(DIR, "settings.json");
  const existing = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  console.log(
    "Profiles:",
    readdirSync(join(DIR, "profiles"))
      .map((f) => f.replace(/\.json$/, ""))
      .join(", "),
  );
  const view: Record<string, string> = {};
  for (const { key, desc, def } of fields(template)) {
    const cur = String(existing[key] ?? def);
    view[key] = values[key] ?? (prompt(`${desc} [${cur}]:`)?.trim() || cur);
  }
  writeFileSync(path, JSON.stringify(render(template, view, existing), null, 2) + "\n");
  console.log("Wrote", path);
}

const BIN = join(homedir(), ".local", "bin");

// Downloads an official installer, shows where it is saved, and runs it with bash after a confirm.
async function installer(name: string, url: string, args: string[] = [], env: Record<string, string> = {}) {
  const script = join(mkdtempSync(join(tmpdir(), "pi-setup-")), "install.sh");
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${name} installer download failed: ${res.status}`);
  await Bun.write(script, res);
  console.log(`${name} is missing. Installer saved to ${script}`);
  if (!confirm("Run it?")) throw new Error(`${name} install declined`);
  const { exitCode } = Bun.spawnSync(["bash", script, ...args], {
    stdio: ["inherit", "inherit", "inherit"],
    env: { ...process.env, ...env },
  });
  if (exitCode !== 0) throw new Error(`${name} installer failed (${exitCode})`);
}

async function setupPi() {
  if (Bun.which("pi")) return;
  run(["bun", "add", "-g", "@earendil-works/pi-coding-agent"]);
}

// Installs cbmem systemd user socket + per-connection service units so sandboxed Pi can reach host cbmem.
export function installCbmemSystemdUnits(templateDir: string, unitDir: string) {
  mkdirSync(unitDir, { recursive: true });
  for (const name of ["cbmem.socket", "cbmem@.service"]) {
    copyFileSync(join(templateDir, name), join(unitDir, name));
  }
}

// Official installer with --skip-config: the binary only, no agent config (extensions/cbmem/index.ts wires it into pi).
async function setupCbm() {
  if (!existsSync(join(BIN, "codebase-memory-mcp"))) {
    await installer(
      "codebase-memory-mcp",
      "https://raw.githubusercontent.com/DeusData/codebase-memory-mcp/main/install.sh",
      [`--dir=${BIN}`, "--skip-config"],
    );
  }
  if (process.platform === "linux") {
    const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    const unitDir = join(configHome, "systemd", "user");
    installCbmemSystemdUnits(join(DIR, "templates", "systemd"), unitDir);
    console.log("Installed cbmem systemd user units in", unitDir);
    if (Bun.which("systemctl")) {
      const reload = Bun.spawnSync(["systemctl", "--user", "daemon-reload"], {
        stdio: ["inherit", "inherit", "inherit"],
      });
      const enable =
        reload.exitCode === 0
          ? Bun.spawnSync(["systemctl", "--user", "enable", "--now", "cbmem.socket"], {
              stdio: ["inherit", "inherit", "inherit"],
            })
          : reload;
      if (enable.exitCode !== 0) {
        console.warn("Could not enable cbmem.socket; run `systemctl --user enable --now cbmem.socket` manually.");
      }
    }
  }
}

// Portable skills (handoff, to-impl-plan, codebase-memory, tdd, ...) into ~/.agents/skills. fill.py marks an install.
// ponytail: install-if-missing only; update with the agent-skills installer and --force.
async function setupSkills() {
  if (existsSync(join(homedir(), ".agents", "skills", "handoff", "scripts", "fill.py"))) return;
  const vendor = Bun.which("npx") ? [] : ["--no-vendor"];
  if (vendor.length) console.log("npx not found: skipping the vendor skills (tdd, diagnosing-bugs, ...).");
  await installer("agent-skills", "https://raw.githubusercontent.com/smb374/agent-skills/main/install.sh", vendor);
}

// Worktrunk (`wt`) for git worktrees. Flat install into BIN; the installer leaves shell rc files alone.
async function setupWt() {
  if (Bun.which("wt") || existsSync(join(BIN, "wt"))) return;
  await installer(
    "worktrunk",
    "https://github.com/max-sixty/worktrunk/releases/latest/download/worktrunk-installer.sh",
    [],
    {
      WORKTRUNK_UNMANAGED_INSTALL: BIN,
    },
  );
  console.log("Optional: run `wt config shell install` so `wt switch` can change directories.");
}

// Seeds ~/.config/dcg/config.toml from the repo template only when missing, so per-machine packs survive.
export function ensureDcgConfig(templatePath: string, targetPath: string): boolean {
  if (existsSync(targetPath)) return false;
  mkdirSync(dirname(targetPath), { recursive: true });
  copyFileSync(templatePath, targetPath);
  return true;
}

// Destructive Command Guard (`dcg`) for bash/bg_run (extensions/dcg/index.ts wires it into pi).
async function setupDcg() {
  if (!Bun.which("dcg") && !existsSync(join(BIN, "dcg"))) {
    await installer(
      "dcg",
      "https://github.com/Dicklesworthstone/destructive_command_guard/releases/latest/download/install.sh",
      ["--dest", BIN, "--no-configure", "--verify"],
    );
    console.log("Optional: run `dcg install` to register hooks for other coding agents.");
  }
  const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const target = join(configHome, "dcg", "config.toml");
  if (ensureDcgConfig(join(DIR, "templates", "dcg.config.toml"), target)) console.log("Wrote", target);
}

// Installs ~/.local/bin/sandbox-run and ~/.local/bin/pi shims pointing at scripts/sandbox-run.ts.
export function installSandboxShims(repoDir: string, binDir: string) {
  mkdirSync(binDir, { recursive: true });
  const script = join(repoDir, "scripts", "sandbox-run.ts");
  const sandboxRun = join(binDir, "sandbox-run");
  const piShim = join(binDir, "pi");
  writeFileSync(sandboxRun, `#!/usr/bin/env bash\nexec bun "${script}" "$@"\n`);
  writeFileSync(
    piShim,
    `#!/usr/bin/env bash\nexec bun "${script}" --passthrough --wrap-target pi --self-shim "$0" --sandbox-profile pi "$@"\n`,
  );
  chmodSync(sandboxRun, 0o755);
  chmodSync(piShim, 0o755);
}

const LANDSTRIP_TARGET = (
  {
    "linux-x64": "linux-x64",
    "linux-arm64": "linux-arm64",
    "darwin-arm64": "darwin-arm64",
    "darwin-x64": "darwin-x64",
  } as Record<string, string>
)[`${process.platform}-${process.arch}`];

// Installs native landstrip release tarball (SHA-256 verified), seeds policies, and installs shims.
async function setupLandstrip() {
  if (!Bun.which("landstrip") && !existsSync(join(BIN, "landstrip")) && LANDSTRIP_TARGET) {
    const release = (await (
      await fetch("https://api.github.com/repos/landstrip/landstrip/releases/latest")
    ).json()) as {
      tag_name?: string;
    };
    const tag = release.tag_name;
    if (!tag) throw new Error("Could not resolve latest landstrip release");
    const asset = `landstrip-${tag}-${LANDSTRIP_TARGET}.tar.gz`;
    const url = `https://github.com/landstrip/landstrip/releases/download/${tag}/${asset}`;
    console.log(`landstrip is missing. Latest release: ${url}`);
    if (confirm("Download, verify SHA-256, and install to ~/.local/bin/landstrip?")) {
      const tmp = mkdtempSync(join(tmpdir(), "pi-setup-landstrip-"));
      try {
        const tarPath = join(tmp, asset);
        const [tarRes, shaRes] = await Promise.all([fetch(url), fetch(`${url}.sha256`)]);
        if (!tarRes.ok || !shaRes.ok) throw new Error(`landstrip download failed (${tarRes.status}/${shaRes.status})`);
        const bytes = new Uint8Array(await tarRes.arrayBuffer());
        const expected = (await shaRes.text()).trim().split(/\s+/)[0];
        const actual = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
        if (actual !== expected) throw new Error(`landstrip SHA-256 mismatch: expected ${expected}, got ${actual}`);
        await Bun.write(tarPath, bytes);
        run(["tar", "-xzf", tarPath, "-C", tmp]);
        mkdirSync(BIN, { recursive: true });
        copyFileSync(join(tmp, "landstrip"), join(BIN, "landstrip"));
        chmodSync(join(BIN, "landstrip"), 0o755);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }
  const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  for (const name of ["base.json", "pi.json"]) {
    const target = join(configHome, "landstrip", name);
    if (ensureDcgConfig(join(DIR, "templates", "landstrip", name), target)) console.log("Wrote", target);
  }
  installSandboxShims(DIR, BIN);
  console.log("Installed sandbox-run and pi shims in", BIN);
}

if (import.meta.main) {
  const i = process.argv.indexOf("--values");
  const values = i > 0 ? JSON.parse(readFileSync(process.argv[i + 1], "utf8")) : {};
  syncRepo();
  await setupPi();
  writeSettings(values);
  await setupCbm();
  await setupSkills();
  await setupWt();
  await setupDcg();
  await setupLandstrip();
  console.log("Done. Run `pi`, then `/login`.");
}
