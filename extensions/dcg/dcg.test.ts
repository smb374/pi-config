import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { evaluateDcg, parseHookOutput, registerDcg, resolveWorkdir } from "./index.ts";

const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pi-dcg-test-"));

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

function writeStub(name: string, script: string): string {
  const file = path.join(tmpDir, name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

type ToolCallHandler = (
  event: { toolName: string; input?: Record<string, unknown> },
  ctx: { cwd: string; hasUI: boolean; ui: { confirm: (title: string, msg: string) => Promise<boolean> } },
) => Promise<{ block: boolean; reason: string } | undefined>;

function setupHandler(options?: Parameters<typeof registerDcg>[1]): ToolCallHandler {
  let handler: ToolCallHandler | undefined;
  const fakePi = {
    on(event: string, fn: ToolCallHandler) {
      if (event === "tool_call") handler = fn;
    },
  } as unknown as ExtensionAPI;
  registerDcg(fakePi, options);
  if (!handler) throw new Error("tool_call handler was not registered");
  return handler;
}

test("resolveWorkdir handles empty, tilde, relative, and absolute paths", () => {
  expect(resolveWorkdir("/work/repo", undefined)).toBe("/work/repo");
  expect(resolveWorkdir("/work/repo", "sub/dir")).toBe("/work/repo/sub/dir");
  expect(resolveWorkdir("/work/repo", "/tmp/other")).toBe("/tmp/other");
  expect(resolveWorkdir("/work/repo", "~")).toBe(os.homedir());
  expect(resolveWorkdir("/work/repo", "~/proj")).toBe(path.join(os.homedir(), "proj"));
});

test("parseHookOutput handles allow, deny, ask, and fails closed on invalid output", () => {
  expect(parseHookOutput("")).toEqual({ kind: "allow" });
  expect(parseHookOutput('{"hookSpecificOutput":{"permissionDecision":"allow"}}')).toEqual({ kind: "allow" });
  expect(
    parseHookOutput('{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"nope"}}'),
  ).toEqual({ kind: "deny", reason: "nope" });
  expect(
    parseHookOutput('{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"check this"}}'),
  ).toEqual({ kind: "ask", reason: "check this" });

  const malformed = parseHookOutput("not json");
  expect(malformed.kind).toBe("deny");
  if (malformed.kind === "deny") expect(malformed.reason).toContain("dcg doctor");

  const unknown = parseHookOutput('{"hookSpecificOutput":{"permissionDecision":"maybe"}}');
  expect(unknown.kind).toBe("deny");
});

test("evaluateDcg fails closed on missing binary, non-zero exit, malformed JSON, and timeout", async () => {
  const missing = await evaluateDcg("ls", tmpDir, { bin: path.join(tmpDir, "no-such-dcg") });
  expect(missing.kind).toBe("deny");
  if (missing.kind === "deny") expect(missing.reason).toContain("check dcg status");

  const nonzeroBin = writeStub("nonzero.sh", "echo 'boom' >&2; exit 2");
  const nonzero = await evaluateDcg("ls", tmpDir, { bin: nonzeroBin });
  expect(nonzero.kind).toBe("deny");
  if (nonzero.kind === "deny") {
    expect(nonzero.reason).toContain("boom");
    expect(nonzero.reason).toContain("check dcg status");
  }

  const badJsonBin = writeStub("badjson.sh", "echo '{broken'");
  const badJson = await evaluateDcg("ls", tmpDir, { bin: badJsonBin });
  expect(badJson.kind).toBe("deny");
  if (badJson.kind === "deny") expect(badJson.reason).toContain("malformed JSON");

  const slowBin = writeStub("slow.sh", "sleep 2");
  const timedOut = await evaluateDcg("ls", tmpDir, { bin: slowBin, timeoutMs: 80 });
  expect(timedOut.kind).toBe("deny");
  if (timedOut.kind === "deny") expect(timedOut.reason).toContain("timed out");
});

test("registerDcg handles ask confirmation and ignores non-shell tools", async () => {
  const askBin = writeStub(
    "ask.sh",
    `printf '%s' '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"confirm me"}}'`,
  );
  const handler = setupHandler({ bin: askBin });

  const ignored = await handler(
    { toolName: "read", input: { path: "README.md" } },
    { cwd: tmpDir, hasUI: false, ui: { confirm: async () => false } },
  );
  expect(ignored).toBeUndefined();

  const approved = await handler(
    { toolName: "bash", input: { command: "git branch -d feat" } },
    { cwd: tmpDir, hasUI: true, ui: { confirm: async () => true } },
  );
  expect(approved).toBeUndefined();

  const declined = await handler(
    { toolName: "bg_run", input: { command: "git branch -d feat" } },
    { cwd: tmpDir, hasUI: true, ui: { confirm: async () => false } },
  );
  expect(declined).toEqual({ block: true, reason: "confirm me" });

  const headless = await handler(
    { toolName: "bash", input: { command: "git branch -d feat" } },
    { cwd: tmpDir, hasUI: false, ui: { confirm: async () => true } },
  );
  expect(headless).toEqual({ block: true, reason: "confirm me" });
});

test("live dcg binary allows safe commands and blocks destructive + configured pack + allow-once commands", async () => {
  const handler = setupHandler();
  const ctx = { cwd: process.cwd(), hasUI: false, ui: { confirm: async () => false } };

  expect(await handler({ toolName: "bash", input: { command: "ls -la" } }, ctx)).toBeUndefined();

  const gitReset = await handler({ toolName: "bash", input: { command: "git reset --hard HEAD~1" } }, ctx);
  expect(gitReset?.block).toBe(true);
  expect(gitReset?.reason).toContain("core.git:reset-hard");
  expect(gitReset?.reason).toContain("dcg allow-once");

  const bgResetOtherCwd = await handler(
    { toolName: "bg_run", input: { command: "git reset --hard HEAD~1", cwd: tmpDir } },
    ctx,
  );
  expect(bgResetOtherCwd?.block).toBe(true);
  expect(bgResetOtherCwd?.reason).toContain("core.git:reset-hard");
  expect(bgResetOtherCwd?.reason).not.toBe(gitReset?.reason);

  const podmanPrune = await handler({ toolName: "bash", input: { command: "podman system prune -af" } }, ctx);
  expect(podmanPrune?.block).toBe(true);
  expect(podmanPrune?.reason).toContain("containers.podman");

  const ghDelete = await handler({ toolName: "bash", input: { command: "gh repo delete org/repo --yes" } }, ctx);
  expect(ghDelete?.block).toBe(true);
  expect(ghDelete?.reason).toContain("platform.github");

  const selfApprove = await handler({ toolName: "bash", input: { command: "dcg allow-once 123456" } }, ctx);
  expect(selfApprove?.block).toBe(true);
  expect(selfApprove?.reason).toContain("dcg-policy-self-weakening");
});
