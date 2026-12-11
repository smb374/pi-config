import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import registerCbmem, { cbmemSocketPath, connectUnixTransport, extractCbmemPath, formatCbmemInput } from "./index.ts";

const SERVICES_KEY = Symbol.for("@gotgenes/pi-permission-system:session-services");

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[SERVICES_KEY];
});

test("extractCbmemPath resolves repo_path, file_path, and cached project roots", () => {
  const roots = new Map([["other", "/home/user/other-repo"]]);

  expect(extractCbmemPath({ tool: "index_repository", args: { repo_path: "/tmp/repo" } }, roots)).toBe("/tmp/repo");
  expect(extractCbmemPath({ tool: "get_file_outline", args: { file_path: ".env" } }, roots)).toBe(".env");
  expect(extractCbmemPath({ tool: "get_file_outline", args: { project: "other", file_path: "src/a.ts" } }, roots)).toBe(
    "/home/user/other-repo/src/a.ts",
  );
  expect(
    extractCbmemPath({ tool: "get_file_outline", args: { project: "other", file_path: "/etc/hosts" } }, roots),
  ).toBe("/etc/hosts");
  expect(
    extractCbmemPath({ tool: "get_file_outline", args: { project: "other", file_path: "~/.ssh/id_rsa" } }, roots),
  ).toBe("~/.ssh/id_rsa");
  expect(extractCbmemPath({ tool: "search_graph", args: { project: "other", query: "foo" } }, roots)).toBe(
    "/home/user/other-repo",
  );
  expect(extractCbmemPath({ tool: "search_graph", args: { project: "unknown" } }, roots)).toBeUndefined();
  expect(extractCbmemPath({ tool: "search_graph", args: "bad" }, roots)).toBeUndefined();
  expect(extractCbmemPath({}, roots)).toBeUndefined();
});

test("formatCbmemInput formats grammatical fragments and declines malformed input", () => {
  expect(formatCbmemInput({ tool: "index_repository", args: { repo_path: "/tmp/repo" } })).toBe(
    "running index_repository on /tmp/repo",
  );
  expect(formatCbmemInput({ tool: "get_file_outline", args: { file_path: "src/a.ts" } })).toBe(
    "running get_file_outline on src/a.ts",
  );
  expect(formatCbmemInput({ tool: "get_file_outline", args: { file_path: "src/a.ts", project: "other" } })).toBe(
    "running get_file_outline on src/a.ts in other",
  );
  expect(formatCbmemInput({ tool: "search_graph", args: { project: "other" } })).toBe(
    "running search_graph in project other",
  );
  expect(formatCbmemInput({ tool: "get_code_snippet", args: { qualified_name: "pkg.Foo" } })).toBe(
    "running get_code_snippet for pkg.Foo",
  );
  expect(formatCbmemInput({ tool: "trace_path", args: { function_name: "run" } })).toBe("running trace_path for run");
  expect(formatCbmemInput({ tool: "list_projects" })).toBe("running list_projects");
  expect(formatCbmemInput({ tool: "" })).toBeUndefined();
  expect(formatCbmemInput({})).toBeUndefined();
});

test("registers extractor and formatter on permissions:ready and disposes on re-emit and shutdown", () => {
  const eventHandlers = new Map<string, (data: unknown) => void>();
  const lifecycleHandlers = new Map<string, () => void>();
  const fakePi = {
    events: { on: (name: string, fn: (data: unknown) => void) => eventHandlers.set(name, fn) },
    on: (name: string, fn: () => void) => lifecycleHandlers.set(name, fn),
    registerTool: () => {},
  } as unknown as ExtensionAPI;

  const extractors = new Map<string, (input: Record<string, unknown>) => string | undefined>();
  const formatters = new Map<string, (input: Record<string, unknown>) => string | undefined>();
  const service = {
    registerToolAccessExtractor(name: string, fn: (input: Record<string, unknown>) => string | undefined) {
      if (extractors.has(name)) throw new Error(`duplicate extractor: ${name}`);
      extractors.set(name, fn);
      return () => {
        if (extractors.get(name) === fn) extractors.delete(name);
      };
    },
    registerToolInputFormatter(name: string, fn: (input: Record<string, unknown>) => string | undefined) {
      if (formatters.has(name)) throw new Error(`duplicate formatter: ${name}`);
      formatters.set(name, fn);
      return () => {
        if (formatters.get(name) === fn) formatters.delete(name);
      };
    },
  };
  (globalThis as Record<symbol, unknown>)[SERVICES_KEY] = new Map([["sess-1", service]]);

  registerCbmem(fakePi);
  const onReady = eventHandlers.get("permissions:ready");
  expect(onReady).toBeDefined();
  onReady?.({ sessionId: "sess-1" });
  expect(extractors.get("cbmem")?.({ tool: "index_repository", args: { repo_path: "/tmp/x" } })).toBe("/tmp/x");
  expect(formatters.get("cbmem")?.({ tool: "list_projects" })).toBe("running list_projects");

  onReady?.({ sessionId: "sess-1" });
  expect(extractors.has("cbmem")).toBe(true);
  expect(formatters.has("cbmem")).toBe(true);

  lifecycleHandlers.get("session_shutdown")?.();
  expect(extractors.has("cbmem")).toBe(false);
  expect(formatters.has("cbmem")).toBe(false);
});

test("cbmemSocketPath prefers CBMEM_SOCKET over XDG_RUNTIME_DIR", () => {
  expect(cbmemSocketPath({ CBMEM_SOCKET: "/custom/cbmem.sock", XDG_RUNTIME_DIR: "/run/user/1000" })).toBe(
    "/custom/cbmem.sock",
  );
  expect(cbmemSocketPath({ XDG_RUNTIME_DIR: "/run/user/1000" })).toBe("/run/user/1000/cbmem.sock");
  expect(cbmemSocketPath({})).toBeUndefined();
});

test("connectUnixTransport exchanges JSON-RPC lines and rejects missing sockets", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-cbmem-sock-"));
  const sockPath = join(dir, "cbmem.sock");
  const server = createServer((socket) => {
    createInterface({ input: socket }).on("line", (line) => {
      const msg = JSON.parse(line);
      socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(sockPath, resolve));
  try {
    const conn = await connectUnixTransport(sockPath);
    const reply = new Promise<string>((resolve) => {
      createInterface({ input: conn.input }).once("line", resolve);
    });
    conn.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`);
    expect(JSON.parse(await reply)).toEqual({ jsonrpc: "2.0", id: 1, result: { ok: true } });
    conn.close();

    await expect(connectUnixTransport(join(dir, "missing.sock"))).rejects.toThrow();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
