import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import extension, { refreshEnv } from "./index.ts";

type Store = { get(key: string): string | undefined; has(key: string): boolean };
const store = () => (globalThis as unknown as Record<symbol, Store>)[Symbol.for("pi-config:agent-env")] as Store;

let dir: string;
let file: string;
let calls: [string, string | undefined][];
const notify = (message: string, level?: string) => calls.push([message, level]);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agent-env-"));
  file = join(dir, ".env");
  calls = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (content: string, mode = 0o600) => {
  writeFileSync(file, content);
  chmodSync(file, mode);
};

test("store exposes .env keys but not on process.env", () => {
  write("AGENT_ENV_TEST_KEY=v\n");
  refreshEnv(file, notify);
  expect(store().get("AGENT_ENV_TEST_KEY")).toBe("v");
  expect(store().has("AGENT_ENV_TEST_KEY")).toBe(true);
  expect(process.env.AGENT_ENV_TEST_KEY).toBeUndefined();
});

test("store does not fall back to process.env", () => {
  process.env.AGENT_ENV_ONLY_PROC = "p";
  try {
    write("A=1\n");
    refreshEnv(file, notify);
    expect(store().get("AGENT_ENV_ONLY_PROC")).toBeUndefined();
    expect(store().has("AGENT_ENV_ONLY_PROC")).toBe(false);
  } finally {
    delete process.env.AGENT_ENV_ONLY_PROC;
  }
});

test("missing .env leaves the store empty without warning", () => {
  refreshEnv(file, notify);
  expect(store().has("X")).toBe(false);
  expect(calls.length).toBe(0);
});

test("reload replaces the store", () => {
  write("A=1\nB=2\n");
  refreshEnv(file, notify);
  write("A=3\n");
  refreshEnv(file, notify);
  expect(store().get("A")).toBe("3");
  expect(store().has("B")).toBe(false);
  rmSync(file);
  refreshEnv(file, notify);
  expect(store().has("A")).toBe(false);
});

test("loose .env mode warns without content", () => {
  write("SECRET=topsecret\n", 0o644);
  refreshEnv(file, notify);
  expect(calls.length).toBe(1);
  expect(calls[0]?.[1]).toBe("warning");
  expect(calls[0]?.[0]).not.toContain("topsecret");
  expect(calls[0]?.[0]).not.toContain("SECRET=");
});

test("unreadable group-accessible .env still warns", () => {
  write("A=1\n", 0o020);
  refreshEnv(file, notify);
  expect(calls.length).toBe(1);
  expect(calls[0]?.[1]).toBe("warning");
});

test("store keeps a __proto__ key", () => {
  write("__proto__=v\n");
  refreshEnv(file, notify);
  expect(store().get("__proto__")).toBe("v");
  expect(store().has("__proto__")).toBe(true);
});

test("factory loads at startup and session_start refreshes", () => {
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    write("A=1\n");
    let handler: ((event: unknown, ctx: unknown) => void) | undefined;
    extension({ on: (name: string, h: any) => name === "session_start" && (handler = h) } as any);
    expect(store().get("A")).toBe("1");
    write("A=2\n", 0o644);
    handler?.({}, { ui: { notify } });
    expect(store().get("A")).toBe("2");
    expect(calls.length).toBe(1);
    expect(calls[0]?.[1]).toBe("warning");
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
});

test("0600 .env mode does not warn", () => {
  write("A=1\n", 0o600);
  refreshEnv(file, notify);
  expect(calls.length).toBe(0);
});
