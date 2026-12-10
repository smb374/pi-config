// Jev authorizer link for @gotgenes/pi-permission-system.
// Registers the chain link "jev", which reviews bash `ask` requests with the Jev classifier.
// Activate with `"authorizerChain": ["jev"]` in extensions/pi-permission-system/config.json.
// MODE "shadow" always defers to the user and logs the verdict Jev would have given;
// MODE "live" acts on it. Every failure path defers.
//
// Trust model: the agent writes the command, so nothing the agent authors besides the command
// reaches Jev, and code-side guards (sentinel rules, opaque scripts, shell comments) run first.
// Jev sees only operator-authored context: user prompts, AGENTS.md, and git state.
// Logic lives in gate.ts (pi-free, tested by gate.test.ts); this file only wires pi events.
import {
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  loadProjectContextFiles,
} from "@earendil-works/pi-coding-agent";

import {
  type AskDetails,
  type AuthorizerLog,
  createAuthorizer,
  extractShellCall,
  type Guidance,
  loadShellTools,
  type Model,
  type ShellCall,
  type ShellToolSpec,
  snapshotGuidance,
  type Verdict,
} from "./gate.ts";

const MODE: "shadow" | "live" = "live";
const LINK_NAME = "jev";
const TASK_PROMPTS = 3;

type PermissionsService = {
  registerAuthorizer(
    name: string,
    authorize: (details: AskDetails, query: unknown, log: AuthorizerLog) => Promise<Verdict>,
  ): () => void;
};

const SERVICES_KEY = Symbol.for("@gotgenes/pi-permission-system:session-services");

function permissionsService(sessionId: string): PermissionsService | undefined {
  const services = (globalThis as Record<symbol, unknown>)[SERVICES_KEY];
  return services instanceof Map ? (services.get(sessionId) as PermissionsService | undefined) : undefined;
}

export default function (pi: ExtensionAPI) {
  let ctx: ExtensionContext | undefined;
  // The user's most recent prompts, newest first. A short follow-up ("go") carries no task on its own.
  let prompts: string[] = [];
  // Full shell calls by tool call id: an ask carries only the unit that triggered it.
  const calls = new Map<string, ShellCall>();
  let shellTools: Record<string, ShellToolSpec> = { bash: { commandArgument: "command" } };
  // Operator guidance, snapshotted at session start so the agent cannot edit what Jev reads.
  let guidance: Promise<Guidance[]> = Promise.resolve([]);
  let dispose: (() => void) | undefined;
  let jev: Promise<Model | undefined> | undefined;

  async function findJev() {
    if (!ctx) return undefined;
    const available = await ctx.modelRegistry.getAvailableOfType("classifier");
    return (
      available.find((m) => m.provider === "typesafe" && m.id === "jev-latest") ??
      available.find((m) => /(^|\/|~)jev/.test(m.id))
    );
  }

  const authorize = createAuthorizer({
    mode: MODE,
    cwd: () => ctx?.cwd,
    notify: (message, level) => ctx?.ui.notify(message, level),
    // Cache the lookup per session, but not a miss or a failure: retry on the next ask.
    findJev: async () => {
      const lookup = (jev ??= findJev());
      try {
        const model = await lookup;
        if (!model) jev = undefined;
        return model;
      } catch (error) {
        jev = undefined;
        throw error;
      }
    },
    classify: (model, context, signal) => ctx!.modelRegistry.classify(model as any, context as any, { signal }),
    guidance: () => guidance,
    prompts: () => prompts,
    shellCall: (id) => (id ? calls.get(id) : undefined),
  });

  pi.events.on("permissions:ready", (data) => {
    const sessionId = (data as { sessionId?: string | null } | undefined)?.sessionId;
    if (!sessionId) return;
    const service = permissionsService(sessionId);
    if (!service) return;
    // permissions:ready repeats (session_start and first before_agent_start); pi creates one extension
    // instance per session, so one disposer suffices. Re-register against the freshest service.
    dispose?.();
    try {
      dispose = service.registerAuthorizer(LINK_NAME, authorize);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx?.ui.notify(`jev-gate: registration failed: ${message}`, "error");
    }
  });

  pi.on("session_start", (_event, c) => {
    ctx = c;
    prompts = [];
    calls.clear();
    jev = undefined;
    const agentDir = getAgentDir();
    const trusted = c.isProjectTrusted();
    shellTools = loadShellTools({ agentDir, cwd: c.cwd, trusted });
    const files = loadProjectContextFiles({ cwd: c.cwd, agentDir });
    guidance = snapshotGuidance(files, { agentDir, cwd: c.cwd, trusted });
  });

  pi.on("before_agent_start", (event, c) => {
    ctx = c;
    if ("prompt" in event && typeof event.prompt === "string")
      prompts = [event.prompt, ...prompts].slice(0, TASK_PROMPTS);
    calls.clear();
  });

  const recordShellCall = (toolName: string, toolCallId: string, args: unknown) => {
    const call = extractShellCall(shellTools[toolName], args, ctx?.cwd);
    if (call) calls.set(toolCallId, call);
  };

  // Record the full command before the permission gate raises its ask. tool_execution_start runs before
  // every tool_call handler, so it does not depend on extension load order (the permission system's
  // tool_call handler can run first and raise the ask before ours records anything).
  pi.on("tool_execution_start", (event) => {
    recordShellCall(event.toolName, event.toolCallId, event.args);
  });

  // Fallback for calls nested in codemode scripts, which may not emit tool_execution_start. Works only when
  // this handler runs before the permission system's; `commandSource` in the log shows whether it did.
  pi.on("tool_call", (event) => {
    recordShellCall(event.toolName, event.toolCallId, event.input);
  });

  pi.on("session_shutdown", () => {
    dispose?.();
    dispose = undefined;
  });
}
