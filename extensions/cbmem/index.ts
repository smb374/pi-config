// Native code-graph tool backed by codebase-memory-mcp over JSON-RPC (systemd Unix socket or stdio).
// Replaces the cbmem entry in mcp.json so that the model gets prompt guidelines
// and so that subagents (which load extensions but not MCP) get the same tool.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { promisify } from "node:util";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const run = promisify(execFile);
// Installed by scripts/setup.ts; full path so pi need not have ~/.local/bin on PATH.
const BIN = join(homedir(), ".local", "bin", "codebase-memory-mcp");
const AUTO_INDEX_MAX_FILES = 5000;

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void };
type McpResult = { content?: { type: string; text?: string }[]; structuredContent?: any; isError?: boolean };
type PermissionsService = {
  registerToolAccessExtractor(
    toolName: string,
    extractor: (input: Record<string, unknown>) => string | undefined,
  ): () => void;
  registerToolInputFormatter(
    toolName: string,
    formatter: (input: Record<string, unknown>) => string | undefined,
  ): () => void;
};

const SERVICES_KEY = Symbol.for("@gotgenes/pi-permission-system:session-services");

function permissionsService(sessionId: string): PermissionsService | undefined {
  const services = (globalThis as Record<symbol, unknown>)[SERVICES_KEY];
  return services instanceof Map ? (services.get(sessionId) as PermissionsService | undefined) : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function argsRecord(input: Record<string, unknown>): Record<string, unknown> {
  const raw = input.args;
  return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

export function extractCbmemPath(
  input: Record<string, unknown>,
  roots: ReadonlyMap<string, string>,
): string | undefined {
  const args = argsRecord(input);
  const repoPath = nonEmptyString(args.repo_path);
  if (repoPath) return repoPath;
  const filePath = nonEmptyString(args.file_path);
  const project = nonEmptyString(args.project);
  const projectRoot = project ? roots.get(project) : undefined;
  if (filePath) {
    if (isAbsolute(filePath) || filePath === "~" || filePath.startsWith("~/") || !projectRoot) return filePath;
    return join(projectRoot, filePath);
  }
  return projectRoot;
}

export function formatCbmemInput(input: Record<string, unknown>): string | undefined {
  const tool = nonEmptyString(input.tool);
  if (!tool) return undefined;
  const args = argsRecord(input);
  const repoPath = nonEmptyString(args.repo_path);
  if (repoPath) return `running ${tool} on ${repoPath}`;
  const filePath = nonEmptyString(args.file_path);
  const project = nonEmptyString(args.project);
  if (filePath) return project ? `running ${tool} on ${filePath} in ${project}` : `running ${tool} on ${filePath}`;
  if (project) return `running ${tool} in project ${project}`;
  const qualified = nonEmptyString(args.qualified_name);
  if (qualified) return `running ${tool} for ${qualified}`;
  const fn = nonEmptyString(args.function_name);
  if (fn) return `running ${tool} for ${fn}`;
  return `running ${tool}`;
}

type Transport = {
  input: Readable;
  write: (line: string) => void;
  close: () => void;
  onClose: (cb: (error: Error) => void) => void;
};

export function cbmemSocketPath(env: Record<string, string | undefined> = process.env): string | undefined {
  const explicit = nonEmptyString(env.CBMEM_SOCKET);
  if (explicit) return explicit;
  const runtime = nonEmptyString(env.XDG_RUNTIME_DIR);
  return runtime ? join(runtime, "cbmem.sock") : undefined;
}

export function connectUnixTransport(socketPath: string): Promise<Transport> {
  return new Promise((resolve, reject) => {
    const sock = createConnection(socketPath);
    const onInitialError = (err: Error) => {
      sock.destroy();
      reject(err);
    };
    sock.once("error", onInitialError);
    sock.once("connect", () => {
      sock.off("error", onInitialError);
      resolve({
        input: sock,
        write: (line) => sock.write(line),
        close: () => sock.destroy(),
        onClose: (cb) => {
          sock.once("error", cb);
          sock.once("close", () => cb(new Error("codebase-memory-mcp socket closed")));
        },
      });
    });
  });
}

function spawnTransport(): Transport {
  // Neutral cwd: the server auto-indexes its cwd on start. That races with index_repository and skips the file limit.
  const child = spawn(BIN, [], { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] });
  child.stderr.resume();
  return {
    input: child.stdout,
    write: (line) => child.stdin.write(line),
    close: () => {
      child.kill();
    },
    onClose: (cb) => {
      child.once("error", cb);
      child.once("exit", (code) => cb(new Error(`codebase-memory-mcp exited (code ${code})`)));
    },
  };
}

let transport: Transport | undefined;
let ready: Promise<void> | undefined;
let nextId = 1;
const pending = new Map<number, Pending>();

function send(message: object) {
  transport!.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

function request(method: string, params: object, signal?: AbortSignal): Promise<any> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      pending.delete(id);
      send({ method: "notifications/cancelled", params: { requestId: id } });
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    pending.set(id, {
      resolve: (v) => (signal?.removeEventListener("abort", onAbort), resolve(v)),
      reject: (e) => (signal?.removeEventListener("abort", onAbort), reject(e)),
    });
    send({ id, method, params });
  });
}

function start(): Promise<void> {
  if (ready) return ready;
  ready = (async () => {
    const sockPath = cbmemSocketPath();
    let conn: Transport;
    if (sockPath && existsSync(sockPath)) {
      try {
        conn = await connectUnixTransport(sockPath);
      } catch {
        conn = spawnTransport();
      }
    } else {
      conn = spawnTransport();
    }
    transport = conn;
    createInterface({ input: conn.input }).on("line", (line) => {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    });
    const fail = (error: Error) => {
      if (transport === conn) (transport = undefined), (ready = undefined);
      for (const p of pending.values()) p.reject(error);
      pending.clear();
    };
    conn.onClose(fail);
    try {
      await request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "pi-cbmem", version: "1" },
      });
      send({ method: "notifications/initialized" });
    } catch {
      conn.close();
      fail(new Error("codebase-memory-mcp initialize failed"));
      throw new Error("codebase-memory-mcp initialize failed");
    }
  })();
  ready.catch(() => {
    ready = undefined;
  });
  return ready;
}

async function call(tool: string, args: object, signal?: AbortSignal): Promise<McpResult> {
  await start();
  const result: McpResult = await request("tools/call", { name: tool, arguments: args }, signal);
  if (result.isError) throw new Error(text(result) || `${tool} failed`);
  return result;
}

const text = (r: McpResult) => (r.content ?? []).map((c) => c.text ?? "").join("\n");

// git root -> project name. Only successful lookups are cached.
const projects = new Map<string, string>();
// shortcut: explicit args.project resolves to a disk path after list_projects runs once in this process.
const projectRoots = new Map<string, string>();

function recordProjects(result: McpResult) {
  for (const p of result.structuredContent?.projects ?? []) {
    if (typeof p?.name === "string" && typeof p?.root_path === "string") projectRoots.set(p.name, p.root_path);
  }
}

async function resolveProject(cwd: string, signal: AbortSignal | undefined, notify: (msg: string) => void) {
  const root = await run("git", ["rev-parse", "--show-toplevel"], { cwd })
    .then((r) => r.stdout.trim())
    .catch(() => {
      throw new Error(`${cwd} is not in a git repo. The code graph needs one. Use grep/find/read.`);
    });
  const cached = projects.get(root);
  if (cached) return cached;

  const list = await call("list_projects", { format: "json", limit: 500 }, signal);
  recordProjects(list);
  const hit = (list.structuredContent?.projects ?? []).find((p: any) => p.root_path === root);
  if (hit) {
    // ponytail: the server's watcher only sees edits while it runs. Once per session, reindex
    // (incremental) when HEAD moved (pull, checkout, reset, commit) after the last index.
    const status = text(await call("index_status", { project: hit.name }, signal));
    const indexedAt = Date.parse(status.match(/indexed_at: (\S+)/)?.[1] ?? "") || 0;
    const moved = await run("git", ["reflog", "-1", "--format=%ct"], { cwd: root }).then(
      (r) => Number(r.stdout) * 1000,
      () => 0,
    );
    if (moved > indexedAt) {
      notify(`cbmem: HEAD moved since the last index; reindexing ${root}…`);
      await call("index_repository", { repo_path: root, mode: "moderate" }, signal);
    }
    return (projects.set(root, hit.name), hit.name as string);
  }

  const files = (await run("git", ["ls-files"], { cwd: root, maxBuffer: 256 * 1024 * 1024 })).stdout
    .split("\n")
    .filter(Boolean).length;
  if (files > AUTO_INDEX_MAX_FILES)
    throw new Error(
      `${root} has no index and ${files} files (auto-index limit ${AUTO_INDEX_MAX_FILES}). ` +
        `Ask the user with ask_user_question. On yes, call cbmem with tool "index_repository" and args {"repo_path":"${root}","mode":"moderate"}. Until then, use grep/find/read.`,
    );
  notify(`cbmem: indexing ${root} (${files} files)…`);
  await call("index_repository", { repo_path: root, mode: "moderate" }, signal);
  const again = await call("list_projects", { format: "json", limit: 500 }, signal);
  recordProjects(again);
  const name = (again.structuredContent?.projects ?? []).find((p: any) => p.root_path === root)?.name;
  if (!name) throw new Error(`Indexed ${root}, but list_projects does not show it.`);
  notify(`cbmem: indexed ${root} as ${name}`);
  return (projects.set(root, name), name as string);
}

const CBMEM_TOOLS = [
  "get_architecture",
  "get_file_outline",
  "detect_changes",
  "search_code",
  "check_index_coverage",
  "get_graph_schema",
  "index_status",
  "list_projects",
  "index_repository",
  "trace_path",
  "search_graph",
  "get_code_snippet",
  "query_graph",
] as const;

export default function (pi: ExtensionAPI) {
  let disposeExtractor: (() => void) | undefined;
  let disposeFormatter: (() => void) | undefined;

  pi.events.on("permissions:ready", (data) => {
    const sessionId = (data as { sessionId?: string | null } | undefined)?.sessionId;
    if (!sessionId) return;
    const service = permissionsService(sessionId);
    if (!service) return;
    disposeExtractor?.();
    disposeFormatter?.();
    disposeExtractor = undefined;
    disposeFormatter = undefined;
    try {
      disposeExtractor = service.registerToolAccessExtractor("cbmem", (input) => extractCbmemPath(input, projectRoots));
      disposeFormatter = service.registerToolInputFormatter("cbmem", formatCbmemInput);
    } catch {
      disposeExtractor?.();
      disposeFormatter?.();
      disposeExtractor = undefined;
      disposeFormatter = undefined;
    }
  });

  pi.on("session_shutdown", () => {
    disposeExtractor?.();
    disposeFormatter?.();
    disposeExtractor = undefined;
    disposeFormatter = undefined;
    transport?.close();
  });

  pi.registerTool({
    name: "cbmem",
    label: "Code Graph",
    description:
      "Query the code graph of the current git repo (codebase-memory-mcp). Pass {tool, args}; `project` is filled from the git root when omitted. " +
      "Core tools: search_graph finds symbols (args: name_pattern regex, query BM25 keywords, label, file_pattern glob, limit, offset) and returns qualified names, files, line ranges, in/out degree; " +
      "trace_path lists callers or callees (args: function_name exact symbol name, direction inbound|outbound, depth 1-15, default 3); " +
      "get_code_snippet reads one symbol's source (args: qualified_name, include_neighbors); " +
      "query_graph runs read-only Cypher (args: query, max_rows; add LIMIT to broad queries). " +
      "Others: get_architecture (overview, layers, hotspots), get_file_outline (symbols in one file), detect_changes (impact of the git diff), search_code (graph-ranked text search), check_index_coverage (verify cited paths), get_graph_schema, index_status, list_projects, index_repository.",
    promptSnippet:
      "Code graph (search_graph, trace_path, get_code_snippet, query_graph, get_architecture, get_file_outline, detect_changes, ...)",
    promptGuidelines: [
      "For any structural code question (where a symbol is defined, what exists, how code connects), use cbmem before grep, find, or read: search_graph to find symbols, trace_path for callers and callees, get_code_snippet to read one symbol instead of the whole file.",
      "Use grep/find/read for literal text, config, docs, non-code files, and edits in files you already know.",
      "If cbmem returns nothing for a symbol you expect, check with grep before you conclude that it does not exist.",
      "cbmem resolves the project from the current git root. Omit project unless you must query another repo.",
      "Before you change a function signature or behavior, use cbmem trace_path with direction inbound to see the impact.",
      "Use cbmem query_graph when search_graph and trace_path cannot express the question. Call get_graph_schema to see labels and edge types.",
      "Before you call cbmem (especially query_graph Cypher), read the codebase-memory skill. It names the codebase-memory-mcp tools; call each one as cbmem {tool, args}.",
      'The index refreshes by itself. If results still disagree with the files (a symbol you can read is missing, or line ranges are off), call cbmem index_repository {repo_path: <git root>, mode: "moderate"} once, then retry.',
      "A subagent gets cbmem only when its tools: frontmatter lists it. Otherwise, query the graph yourself and put the findings in its prompt: qualified symbols, paths, call chains, coverage gaps.",
      "Before an exhaustive or negative claim from the graph (no callers, dead code, full impact), call cbmem check_index_coverage with the cited paths, and read the reported gaps.",
    ],
    parameters: Type.Object({
      tool: Type.Union(CBMEM_TOOLS.map((t) => Type.Literal(t))),
      args: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Raw tool arguments." })),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    async execute(_id, params, signal, _onUpdate, ctx) {
      const args: Record<string, unknown> = { ...(params.args ?? {}) };
      if (params.tool !== "list_projects" && params.tool !== "index_repository" && args.project === undefined)
        args.project = await resolveProject(ctx.cwd, signal, (m) => ctx.ui.notify(m, "info"));
      const result = await call(params.tool, args, signal);
      if (params.tool === "list_projects") recordProjects(result);
      return { content: [{ type: "text", text: text(result) }], details: undefined };
    },
  });
}
