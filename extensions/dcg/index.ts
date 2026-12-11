import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SHELL_TOOLS = new Set(["bash", "bg_run"]);
const DEFAULT_TIMEOUT_MS = 5000;

export type DcgDecision = { kind: "allow" } | { kind: "deny"; reason: string } | { kind: "ask"; reason: string };

export interface DcgOptions {
  bin?: string;
  timeoutMs?: number;
  spawnCwd?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && !Array.isArray(value) && typeof value === "object";
}

function failClosedReason(detail: string): string {
  return `Blocked by dcg guard (fail-closed: ${detail}). Stop and ask the user to check dcg status (run \`dcg doctor\`).`;
}

export function resolveWorkdir(sessionCwd: string, rawCwd: unknown): string {
  if (typeof rawCwd !== "string" || !rawCwd.trim()) return sessionCwd;
  const trimmed = rawCwd.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2));
  return path.resolve(sessionCwd, trimmed);
}

export function parseHookOutput(stdout: string): DcgDecision {
  const trimmed = stdout.trim();
  if (!trimmed) return { kind: "allow" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { kind: "deny", reason: failClosedReason("malformed JSON from dcg") };
  }

  const hookOutput = isRecord(parsed) && isRecord(parsed.hookSpecificOutput) ? parsed.hookSpecificOutput : undefined;
  const decision = typeof hookOutput?.permissionDecision === "string" ? hookOutput.permissionDecision : undefined;
  const reason =
    typeof hookOutput?.permissionDecisionReason === "string" && hookOutput.permissionDecisionReason.trim()
      ? hookOutput.permissionDecisionReason.trim()
      : undefined;

  if (decision === "allow") return { kind: "allow" };
  if (decision === "deny") return { kind: "deny", reason: reason ?? "Blocked by dcg." };
  if (decision === "ask") return { kind: "ask", reason: reason ?? "dcg requested review for this command." };
  return { kind: "deny", reason: failClosedReason("unexpected decision payload from dcg") };
}

// Invokes dcg in PreToolUse hook mode so POSIX parsing, heredoc scanning,
// cwd-scoped allow-once codes, and allow-once permits match other agents.
export function evaluateDcg(command: string, workdir: string, options: DcgOptions = {}): Promise<DcgDecision> {
  const bin = options.bin ?? (process.env.DCG_BIN || "dcg");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const spawnCwd = options.spawnCwd ?? workdir;

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (decision: DcgDecision) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(decision);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, [], { cwd: spawnCwd, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      settle({ kind: "deny", reason: failClosedReason(`spawn failed: ${detail}`) });
      return;
    }

    if (!child.stdin || !child.stdout) {
      child.kill("SIGKILL");
      settle({ kind: "deny", reason: failClosedReason("missing stdio pipes") });
      return;
    }

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });

    timer = setTimeout(() => {
      child.kill("SIGKILL");
      settle({ kind: "deny", reason: failClosedReason(`timed out after ${timeoutMs}ms`) });
    }, timeoutMs);

    child.on("error", (error) => {
      settle({ kind: "deny", reason: failClosedReason(`process error: ${error.message}`) });
    });

    child.on("close", (code, signal) => {
      if (signal) {
        settle({ kind: "deny", reason: failClosedReason(`terminated by signal ${signal}`) });
        return;
      }
      if (code !== 0) {
        const detail = stderr.trim().split("\n")[0] || `exit code ${code}`;
        settle({ kind: "deny", reason: failClosedReason(detail) });
        return;
      }
      settle(parseHookOutput(stdout));
    });

    child.stdin.on("error", () => {});
    const payload = JSON.stringify({
      tool_name: "Bash",
      tool_input: { command },
      cwd: workdir,
    });
    child.stdin.end(payload);
  });
}

export function registerDcg(pi: ExtensionAPI, options: DcgOptions = {}) {
  pi.on("tool_call", async (event, ctx) => {
    if (!SHELL_TOOLS.has(event.toolName)) return undefined;
    const rawInput: unknown = event.input;
    const input = isRecord(rawInput) ? rawInput : undefined;
    const command = typeof input?.command === "string" ? input.command : "";
    if (!command.trim()) return undefined;

    const workdir = resolveWorkdir(ctx.cwd, input?.cwd);
    const decision = await evaluateDcg(command, workdir, { ...options, spawnCwd: ctx.cwd });
    if (decision.kind === "allow") return undefined;
    if (decision.kind === "ask" && ctx.hasUI) {
      const approved = await ctx.ui.confirm("dcg review", decision.reason);
      if (approved) return undefined;
    }
    return { block: true, reason: decision.reason };
  });
}

export default function (pi: ExtensionAPI) {
  registerDcg(pi);
}
