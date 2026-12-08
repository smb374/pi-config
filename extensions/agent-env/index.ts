// Values never go to process.env: every bash tool child process would inherit them.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { parse } from "./parse.ts";

const STORE_KEY = Symbol.for("pi-config:agent-env");

type Notify = (message: string, level?: "warning") => void;

export function refreshEnv(path: string, notify?: Notify): void {
  let values: Record<string, string> = {};
  try {
    // Checked before the read: a file that is group-readable but not owner-readable must still warn.
    if (statSync(path).mode & 0o077) notify?.(`${path} is readable by group or others; run chmod 600 on it`, "warning");
    values = parse(readFileSync(path, "utf8"));
  } catch {
    // Missing or unreadable .env leaves the store empty.
  }
  const map = new Map(Object.entries(values));
  (globalThis as Record<symbol, unknown>)[STORE_KEY] = {
    get: (key: string) => map.get(key),
    has: (key: string) => map.has(key),
  };
}

export default function (pi: ExtensionAPI) {
  refreshEnv(join(getAgentDir(), ".env"));
  pi.on("session_start", (_event, ctx) => {
    refreshEnv(join(getAgentDir(), ".env"), (message, level) => ctx.ui.notify(message, level));
  });
}
