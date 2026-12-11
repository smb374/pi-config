#!/usr/bin/env bun
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface SandboxOptions {
  rw: string[];
  ro: string[];
  ssh: boolean;
  podman: boolean;
  noWayland: boolean;
  policies: string[];
  profiles: string[];
  sandboxLog?: string;
  noSandbox: boolean;
  cmd: string[];
}

export interface PolicyOverlay {
  filesystem?: { allowWrite?: string[]; allowRead?: string[] };
  network?: { allowUnixSockets?: string[] };
}

const VALUE_FLAGS = new Set(["--rw", "--ro", "--sandbox-policy", "--sandbox-profile", "--sandbox-log"]);

// Parses wrapper flags. In `passthrough` mode (used by the `pi` shim), unknown flags stay in `cmd`
// so `pi -p "..."`, `--continue`, `--model`, etc. pass through untouched.
export function parseArgs(argv: string[], passthrough = false): SandboxOptions {
  const opts: SandboxOptions = {
    rw: [],
    ro: [],
    ssh: false,
    podman: false,
    noWayland: false,
    policies: [],
    profiles: [],
    noSandbox: false,
    cmd: [],
  };

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === "--") {
      opts.cmd.push(...argv.slice(i + 1));
      break;
    }
    if (VALUE_FLAGS.has(arg)) {
      const val = argv[i + 1];
      if (!val) throw new Error(`Missing value for ${arg}`);
      if (arg === "--rw") opts.rw.push(val);
      else if (arg === "--ro") opts.ro.push(val);
      else if (arg === "--sandbox-policy") opts.policies.push(val);
      else if (arg === "--sandbox-profile") opts.profiles.push(val);
      else if (arg === "--sandbox-log") opts.sandboxLog = val;
      i += 2;
      continue;
    }
    if (arg === "--ssh") {
      opts.ssh = true;
      i += 1;
      continue;
    }
    if (arg === "--podman") {
      opts.podman = true;
      i += 1;
      continue;
    }
    if (arg === "--no-wayland") {
      opts.noWayland = true;
      i += 1;
      continue;
    }
    if (arg === "--no-sandbox") {
      opts.noSandbox = true;
      i += 1;
      continue;
    }
    if (!passthrough) {
      opts.cmd.push(...argv.slice(i));
      break;
    }
    opts.cmd.push(arg);
    i += 1;
  }

  return opts;
}

export function buildOverlay(
  opts: Pick<SandboxOptions, "rw" | "ro" | "ssh" | "podman" | "noWayland">,
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): PolicyOverlay | null {
  const allowWrite = opts.rw.map((p) => (p.startsWith("~") ? p : resolve(cwd, p)));
  const allowRead = opts.ro.map((p) => (p.startsWith("~") ? p : resolve(cwd, p)));
  const allowUnixSockets: string[] = [];

  if (!opts.noWayland) {
    const wayland = env.WAYLAND_DISPLAY?.trim();
    const runtime = env.XDG_RUNTIME_DIR?.trim();
    if (wayland) {
      if (isAbsolute(wayland)) allowUnixSockets.push(wayland);
      else if (runtime) allowUnixSockets.push(join(runtime, wayland));
    }
  }
  const bus = env.DBUS_SESSION_BUS_ADDRESS?.match(/unix:path=([^,;]+)/)?.[1];
  if (bus) allowUnixSockets.push(bus);
  if (opts.ssh) {
    const sock = env.SSH_AUTH_SOCK?.trim();
    if (!sock) throw new Error("--ssh requested, but SSH_AUTH_SOCK is not set");
    allowUnixSockets.push(sock);
  }
  if (opts.podman) {
    const runtime = env.XDG_RUNTIME_DIR?.trim();
    if (!runtime) throw new Error("--podman requested, but XDG_RUNTIME_DIR is not set");
    allowUnixSockets.push(join(runtime, "podman", "podman.sock"));
  }

  const overlay: PolicyOverlay = {};
  if (allowWrite.length || allowRead.length) {
    overlay.filesystem = {};
    if (allowWrite.length) overlay.filesystem.allowWrite = allowWrite;
    if (allowRead.length) overlay.filesystem.allowRead = allowRead;
  }
  if (allowUnixSockets.length) {
    overlay.network = { allowUnixSockets };
  }

  return Object.keys(overlay).length > 0 ? overlay : null;
}

export function resolvePolicyPath(name: string, configDir: string, fallbackDir: string): string {
  const file = name.endsWith(".json") ? name : `${name}.json`;
  const userPath = join(configDir, file);
  if (existsSync(userPath)) return userPath;
  const fallback = join(fallbackDir, file);
  if (existsSync(fallback)) return fallback;
  throw new Error(`Landstrip policy "${name}" not found in ${configDir} or ${fallbackDir}`);
}

// Finds the first executable `name` on PATH whose realpath is not in `skipRealpaths`.
export function findRealBinary(name: string, skipRealpaths: Set<string>, pathEnv = process.env.PATH ?? ""): string {
  for (const dir of pathEnv.split(":").filter(Boolean)) {
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      const real = realpathSync(candidate);
      if (!skipRealpaths.has(real)) return candidate;
    } catch {
      // Not executable or missing; keep searching.
    }
  }
  throw new Error(`Could not find real "${name}" binary on PATH`);
}

function defaultDirs() {
  const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  return {
    configDir: join(configHome, "landstrip"),
    fallbackDir: join(repoRoot, "templates", "landstrip"),
  };
}

function runDirect(cmd: string[]): never {
  const proc = Bun.spawnSync(cmd, { stdio: ["inherit", "inherit", "inherit"] });
  process.exit(proc.exitCode ?? 1);
}

// Handles one NUL-framed Varlink message from landstrip's --socket monitor.
// Returns a NUL-terminated JSON reply for Ask, or null for oneway Report/Fail.
export function handleMonitorMessage(
  raw: string,
  hooks: {
    onFail?: (msg: string) => void;
    onReport?: (raw: string) => void;
  } = {},
): string | null {
  const onFail = hooks.onFail ?? ((m) => console.error(m));
  let msg: { method?: string; oneway?: boolean; parameters?: Record<string, unknown> };
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (msg.method === "io.github.landstrip.Monitor.Fail") {
    hooks.onReport?.(raw);
    const err = typeof msg.parameters?.error === "string" ? msg.parameters.error : "sandbox failed";
    onFail(`landstrip: ${err}`);
    return null;
  }
  if (msg.oneway || msg.method === "io.github.landstrip.Monitor.Report") {
    hooks.onReport?.(raw);
    return null;
  }
  if (msg.method === "io.github.landstrip.Monitor.Ask") {
    return `${JSON.stringify({
      error: "org.varlink.service.MethodNotImplemented",
      parameters: { method: msg.method },
    })}\0`;
  }
  return null;
}

function resolveLogPath(p: string, cwd: string = process.cwd()): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return resolve(cwd, p);
}

function startSilentMonitor(sockPath: string, logPath?: string) {
  const resolvedLog = logPath ? resolveLogPath(logPath) : undefined;
  if (resolvedLog) mkdirSync(dirname(resolvedLog), { recursive: true });
  const onReport = resolvedLog ? (raw: string) => appendFileSync(resolvedLog, `${raw}\n`) : undefined;
  const buffers = new WeakMap<object, string>();
  return Bun.listen({
    unix: sockPath,
    socket: {
      open(socket) {
        buffers.set(socket, "");
      },
      data(socket, chunk) {
        let buf = (buffers.get(socket) ?? "") + Buffer.from(chunk).toString("utf8");
        let nul = buf.indexOf("\0");
        while (nul !== -1) {
          const frame = buf.slice(0, nul);
          buf = buf.slice(nul + 1);
          const reply = handleMonitorMessage(frame, { onReport });
          if (reply) socket.write(reply);
          nul = buf.indexOf("\0");
        }
        buffers.set(socket, buf);
      },
      close(socket) {
        buffers.delete(socket);
      },
    },
  });
}

async function main() {
  const raw = process.argv.slice(2);
  let passthrough = false;
  let wrapTarget: string | undefined;
  let selfShim: string | undefined;

  let start = 0;
  while (start < raw.length) {
    if (raw[start] === "--passthrough") {
      passthrough = true;
      start += 1;
    } else if (raw[start] === "--wrap-target" && raw[start + 1]) {
      wrapTarget = raw[start + 1];
      start += 2;
    } else if (raw[start] === "--self-shim" && raw[start + 1]) {
      selfShim = raw[start + 1];
      start += 2;
    } else {
      break;
    }
  }

  const opts = parseArgs(raw.slice(start), passthrough);
  let cmd = opts.cmd;
  if (wrapTarget) {
    const skip = new Set<string>();
    for (const p of [selfShim, fileURLToPath(import.meta.url)].filter((x): x is string => Boolean(x))) {
      try {
        skip.add(realpathSync(p));
      } catch {
        skip.add(p);
      }
    }
    const realBin = process.env.PI_REAL_BIN || findRealBinary(wrapTarget, skip);
    cmd = [realBin, ...cmd];
  }

  if (cmd.length === 0) {
    console.error(
      "Usage: sandbox-run [--rw DIR] [--ro DIR] [--ssh] [--podman] [--no-wayland] [--sandbox-policy FILE] [--sandbox-profile NAME] [--sandbox-log FILE] [--no-sandbox] -- <cmd> [args...]",
    );
    process.exit(2);
  }

  // Avoid nesting landstrip (nested user namespaces fail with SANDBOX_SETUP_FAILED).
  if (opts.noSandbox || process.env.LANDSTRIP_SANDBOXED === "1") {
    runDirect(cmd);
  }

  const { configDir, fallbackDir } = defaultDirs();
  const policyFiles = [
    resolvePolicyPath("base", configDir, fallbackDir),
    ...opts.profiles.map((p) => resolvePolicyPath(p, configDir, fallbackDir)),
    ...opts.policies,
  ];

  const overlay = buildOverlay(opts);
  const tmpDir = mkdtempSync(join(tmpdir(), "landstrip-run-"));
  const sockPath = join(tmpDir, "monitor.sock");
  const monitor = startSilentMonitor(sockPath, opts.sandboxLog);
  const onSigInt = () => {};
  let proc: ReturnType<typeof Bun.spawn> | undefined;
  const onSigTerm = () => proc?.kill("SIGTERM");
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  try {
    if (overlay) {
      const overlayPath = join(tmpDir, "overlay.json");
      writeFileSync(overlayPath, `${JSON.stringify(overlay, null, 2)}\n`);
      policyFiles.push(overlayPath);
    }

    const landstripBin = Bun.which("landstrip") ?? join(homedir(), ".local", "bin", "landstrip");
    const args = ["run", "--socket", sockPath, ...policyFiles.flatMap((p) => ["-p", p]), "--", ...cmd];
    proc = Bun.spawn([landstripBin, ...args], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: { ...process.env, LANDSTRIP_SANDBOXED: "1" },
    });
    const exitCode = await proc.exited;
    monitor.stop(true);
    rmSync(tmpDir, { recursive: true, force: true });
    process.exit(exitCode);
  } finally {
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    monitor.stop(true);
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (import.meta.main) void main();
