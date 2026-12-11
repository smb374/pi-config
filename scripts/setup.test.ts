import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDcgConfig, fields, installCbmemSystemdUnits, installSandboxShims, render } from "./setup.ts";

test("settings template fields and render", () => {
  const t = readFileSync(new URL("../templates/settings.json.mustache", import.meta.url), "utf8");
  assert.deepEqual(
    fields(t).map((f) => f.key),
    ["defaultProvider", "defaultModel", "defaultThinkingLevel", "subagentsDefaultProfile"],
  );
  const view = {
    defaultProvider: "p",
    defaultModel: 'm"<&',
    defaultThinkingLevel: "high",
    subagentsDefaultProfile: "home",
  };
  const out = render(t, view, {
    enabledModels: ["a/b"],
    lastChangelogVersion: "9",
    theme: "old",
  });
  assert.equal(out.defaultModel, 'm"<&');
  assert.deepEqual(out.enabledModels, ["a/b"]);
  assert.equal(out.lastChangelogVersion, "9");
  assert.equal(out.theme, "catppuccin-mocha-lavender");
  assert.deepEqual(render(t, view).enabledModels, []);
});

test("ensureDcgConfig seeds missing target and preserves existing config", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-setup-dcg-"));
  try {
    const template = fileURLToPath(new URL("../templates/dcg.config.toml", import.meta.url));
    const target = join(dir, "dcg", "config.toml");
    assert.equal(ensureDcgConfig(template, target), true);
    assert.equal(readFileSync(target, "utf8"), readFileSync(template, "utf8"));

    writeFileSync(target, '[packs]\nenabled = ["custom.pack"]\n');
    assert.equal(ensureDcgConfig(template, target), false);
    assert.equal(readFileSync(target, "utf8"), '[packs]\nenabled = ["custom.pack"]\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installSandboxShims writes executable sandbox-run and pi shims", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-setup-shims-"));
  try {
    installSandboxShims("/repo/pi-config", dir);
    const sr = readFileSync(join(dir, "sandbox-run"), "utf8");
    const pi = readFileSync(join(dir, "pi"), "utf8");
    assert.ok(sr.includes('/repo/pi-config/scripts/sandbox-run.ts" "$@"'));
    assert.ok(pi.includes("--passthrough --wrap-target pi --self-shim"));
    assert.ok(pi.includes("--sandbox-profile pi"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installCbmemSystemdUnits copies socket and template service units", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-setup-systemd-"));
  try {
    const templateDir = fileURLToPath(new URL("../templates/systemd", import.meta.url));
    installCbmemSystemdUnits(templateDir, dir);
    const socket = readFileSync(join(dir, "cbmem.socket"), "utf8");
    const service = readFileSync(join(dir, "cbmem@.service"), "utf8");
    assert.ok(socket.includes("ListenStream=%t/cbmem.sock"));
    assert.ok(socket.includes("Accept=yes"));
    assert.ok(service.includes("ExecStart=%h/.local/bin/codebase-memory-mcp"));
    assert.ok(service.includes("StandardInput=socket"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
