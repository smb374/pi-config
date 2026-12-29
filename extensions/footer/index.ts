// Two-line footer with ASCII icons. Layout adapted from pi-open-tui (MIT, OldSuns):
// https://github.com/OldSuns/pi-open-tui/blob/main/extensions/open-tui/footer.ts
//   L1:   @ short-cwd h host [* HEAD] [git counts] w worktree          & ext statuses
//   L2:   M provider/model:effort                                 ↓out | c% | $cost
//   L3:   (& ext statuses, right-aligned, only when they don't fit on L1)
import { execFile } from "node:child_process";
import { hostname } from "node:os";
import { basename, relative, sep } from "node:path";
import type { ExtensionAPI, ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

type Git = {
  detached: boolean;
  counts: [string, number, ThemeColor][];
  ahead: number;
  behind: number;
  worktree?: string;
};
type Seg = { text: string; compact?: string; priority: number };

const HOST = hostname().split(".")[0] ?? "";

function readGit(cwd: string): Promise<Git | undefined> {
  return new Promise((done) =>
    execFile("git", ["status", "--porcelain=v1", "--branch", "--show-stash"], { cwd, timeout: 2000 }, (err, out) => {
      if (err) return done(undefined);
      const n = { "=": 0, x: 0, "!": 0, r: 0, A: 0, "?": 0, S: 0 };
      const g: Git = { detached: false, counts: [], ahead: 0, behind: 0 };
      for (const line of out.split("\n")) {
        if (line.startsWith("## ")) {
          g.detached = line.startsWith("## HEAD (no branch)");
          const bracket = line.match(/\[([^\]]+)\]$/)?.[1];
          g.ahead = Number(bracket?.match(/ahead (\d+)/)?.[1] ?? 0);
          g.behind = Number(bracket?.match(/behind (\d+)/)?.[1] ?? 0);
        } else if (line.startsWith("# stash ")) n.S = Number(line.slice(8)) || 0;
        else if (line.length >= 3) {
          const [x, y] = line;
          if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) n["="]++;
          else if (x === "?") n["?"]++;
          else if (x === "R") n.r++;
          else if (x === "D" || y === "D") n.x++;
          else {
            if (x !== " ") n.A++;
            if (y === "M") n["!"]++;
          }
        }
      }
      const color: Record<string, ThemeColor> = {
        "=": "error",
        x: "error",
        "!": "warning",
        r: "warning",
        A: "success",
        "?": "muted",
        S: "muted",
      };
      g.counts = Object.entries(n)
        .filter(([, c]) => c > 0)
        .map(([k, c]) => [k, c, color[k] ?? "muted"]);
      done(g);
    }),
  );
}

// Linked worktree: its git dir (.git/worktrees/<name>) differs from the common dir. Returns <name>.
function readWorktree(cwd: string): Promise<string | undefined> {
  return new Promise((done) =>
    execFile(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
      { cwd, timeout: 2000 },
      (err, out) => {
        const [dir, common] = out.trim().split("\n");
        done(err || !dir || dir === common ? undefined : basename(dir));
      },
    ),
  );
}

export const fmtTokens = (n: number) =>
  n < 1000
    ? `${n}`
    : n < 1e4
      ? `${(n / 1e3).toFixed(1)}k`
      : n < 1e6
        ? `${Math.round(n / 1e3)}k`
        : `${(n / 1e6).toFixed(1)}M`;

function tildePath(cwd: string, home = process.env.HOME): string {
  const rel = home ? relative(home, cwd) : "..";
  return rel === "" ? "~" : rel.startsWith("..") || rel.startsWith(sep) ? cwd : `~${sep}${rel}`;
}

export function shortenPath(cwd: string, home = process.env.HOME): string {
  let p = tildePath(cwd, home);
  while (p.length > 1 && p.endsWith(sep)) p = p.slice(0, -1);
  const parts = p.split(sep);
  if (parts.length <= 2) return p;
  const last = parts.pop() ?? "";
  return [
    ...parts.map((seg) => (seg === "" || seg === "~" ? seg : [...seg].slice(0, seg.startsWith(".") ? 2 : 1).join(""))),
    last,
  ].join(sep);
}

// Keep SGR colours set by the extension; replace every other escape/control sequence with a space.
const STATUS_TOKEN =
  /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|(?:\x1b[P\]X^_]|[\x90\x9d\x98\x9e\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c|$)|\x1b[@-Z\\_]|[\u0000-\u001f\u007f-\u009f]/g;
const SGR = /^(?:\x1b\[|\x9b)[0-9;:]*m$/;
// The footer joins statuses itself, so drop separators that an extension puts at either end of its own.
const SEPARATORS = "|│┃¦·";
const EDGE = `(?:(?:\\x1b\\[|\\x9b)[0-9;:]*m|[ ${SEPARATORS}])+`;
const EDGES = new RegExp(`^${EDGE}|${EDGE}$`, "g");
const EDGE_CHARS = new RegExp(`[ ${SEPARATORS}]`, "g");
export function cleanStatus(theme: Theme, text: string): string {
  const s = text
    .replace(STATUS_TOKEN, (t) => (SGR.test(t) ? t : " "))
    .replace(/ {2,}/g, " ")
    .replace(EDGES, (edge) => edge.replace(EDGE_CHARS, ""));
  if (!s || !visibleWidth(s)) return "";
  return /\x1b\[|\x9b/.test(s) ? `${s}\x1b[0m` : theme.fg("muted", s);
}

/** Left/right on one row; the right side wins, the left side truncates. */
function alignRight(left: string, right: string, width: number, theme: Theme): string {
  right = truncateToWidth(right, width, theme.fg("dim", "..."));
  const room = width - visibleWidth(right) - 1;
  if (room <= 0) return " ".repeat(Math.max(0, width - visibleWidth(right))) + right;
  left = truncateToWidth(left, room, theme.fg("dim", "..."));
  return left + " ".repeat(width - visibleWidth(left) - visibleWidth(right)) + right;
}

// ponytail: compact (cwd -> basename) first, then drop whole segments by lowest priority.
// open-tui also truncates segments partially; add that if dropping proves too eager.
function fit(segs: Seg[], max: number): Seg[] {
  const live = segs.map((s) => ({ ...s }));
  const total = () => live.reduce((a, s) => a + visibleWidth(s.text), 0) + Math.max(0, live.length - 1);
  for (const s of live) if (total() > max && s.compact) s.text = s.compact;
  while (total() > max && live.length > 0) {
    const worst = live.reduce((w, s) => (s.priority < w.priority ? s : w));
    live.splice(live.indexOf(worst), 1);
  }
  return live;
}

export function renderFooter(
  theme: Theme,
  width: number,
  d: {
    cwd: string;
    git?: Git;
    provider?: string;
    model: string;
    effort?: string;
    totals: { output: number; cacheRead: number; cacheWrite: number; cost: number; hit?: number };
    statuses: string[];
  },
): string[] {
  if (width <= 0) return [];
  // 2-column horizontal inset aligns footer text with pi-slate's compact composer border and body.
  const pad = width >= 8 ? 2 : 0;
  const inner = width - pad * 2;
  const inset = " ".repeat(pad);
  const fg = theme.fg.bind(theme);
  const dim = (t: string) => fg("dim", t);
  const bar = ` ${dim("|")} `;

  // Line 1
  const segs: Seg[] = [];
  const cwd = shortenPath(d.cwd);
  const base = cwd.split(sep).filter(Boolean).at(-1) ?? cwd;
  segs.push({
    text: `${fg("mdLink", "@")} ${fg("accent", cwd)}`,
    compact: `${fg("mdLink", "@")} ${fg("accent", base)}`,
    priority: 9,
  });
  if (HOST) segs.push({ text: `${dim("h")} ${fg("accent", HOST)}`, priority: 1 });
  if (d.git) {
    const g = d.git;
    const st = g.counts.map(([k, c, col]) => fg(col, `${k}${c}`));
    if (g.ahead && g.behind) st.push(fg("warning", `^v${g.ahead}/${g.behind}`));
    else if (g.ahead) st.push(fg("success", `^${g.ahead}`));
    else if (g.behind) st.push(fg("warning", `v${g.behind}`));
    const counts = st.length ? `${dim("[")}${st.join(" ")}${dim("]")}` : "";
    const gitText = [g.detached ? fg("warning", "* HEAD") : "", counts].filter(Boolean).join(" ");
    if (gitText) segs.push({ text: gitText, priority: 3 });
    if (g.worktree) segs.push({ text: `${dim("w")} ${fg("accent", g.worktree)}`, priority: 2 });
  }
  const statusText = d.statuses.length ? `${fg("mdLink", "&")} ${d.statuses.join(bar)}` : "";
  const statusInline = !!statusText && fit(segs, inner - visibleWidth(statusText) - 1).length === segs.length;
  const fitted1 = fit(segs, statusInline ? inner - visibleWidth(statusText) - 1 : inner);
  const line1 = alignRight(fitted1.map((s) => s.text).join(" "), statusInline ? statusText : "", inner, theme);

  // Line 2
  const effortSuffix =
    d.effort && d.effort !== "off"
      ? `${dim(":")}${fg(`thinking${d.effort.charAt(0).toUpperCase()}${d.effort.slice(1)}` as ThemeColor, d.effort)}`
      : "";
  const compactModel = `${fg("mdLink", "M")} ${fg("text", d.model)}${effortSuffix}`;
  const fullModel = d.provider
    ? `${fg("mdLink", "M")} ${fg("muted", `${d.provider}/`)}${fg("text", d.model)}${effortSuffix}`
    : compactModel;
  const t = d.totals;
  const stats = [fg("success", `↓ ${fmtTokens(t.output)}`)];
  if ((t.cacheRead > 0 || t.cacheWrite > 0) && t.hit !== undefined)
    stats.push(fg(t.hit < 30 ? "error" : t.hit < 70 ? "warning" : "success", `c ${t.hit.toFixed(1)}%`));
  stats.push(fg("warning", `$ ${t.cost.toFixed(3)}`));
  const statsText = stats.join(bar);
  const left2 = d.provider && visibleWidth(fullModel) + 1 + visibleWidth(statsText) > inner ? compactModel : fullModel;
  const line2 = alignRight(left2, statsText, inner, theme);

  const rows = statusInline || !statusText ? [line1, line2] : [line1, line2, alignRight("", statusText, inner, theme)];
  return pad ? rows.map((r) => `${inset}${r}${inset}`) : rows;
}

export default function (pi: ExtensionAPI) {
  let git: Git | undefined;
  let render: (() => void) | undefined;
  let refreshCtx: ExtensionContext | undefined;

  const refreshGit = async () => {
    const ctx = refreshCtx;
    if (!ctx) return;
    const [g, wt] = await Promise.all([readGit(ctx.cwd), readWorktree(ctx.cwd)]);
    git = g && { ...g, worktree: wt };
    render?.();
  };

  pi.on("session_start", (_e, ctx) => {
    if (!ctx.hasUI) return;
    refreshCtx = ctx;
    ctx.ui.setFooter((tui, theme, footerData) => {
      render = () => tui.requestRender();
      const unsub = footerData.onBranchChange(() => void refreshGit());
      // ponytail: fixed 5s poll catches edits made outside pi; make it configurable if large repos lag.
      const poll = setInterval(() => void refreshGit(), 5000);
      poll.unref?.();
      return {
        dispose() {
          clearInterval(poll);
          unsub();
          render = undefined;
        },
        invalidate() {},
        render(width: number): string[] {
          // ponytail: usage totals are recomputed per render; cache by entry count if long sessions lag.
          const totals = {
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            cost: 0,
            hit: undefined as number | undefined,
          };
          for (const e of ctx.sessionManager.getEntries()) {
            const u =
              e.type === "message" && (e.message.role === "assistant" || e.message.role === "toolResult")
                ? (e.message as { usage?: any }).usage
                : e.type === "branch_summary" || e.type === "compaction"
                  ? (e as { usage?: any }).usage
                  : undefined;
            if (!u) continue;
            const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
            const [inp, cr, cw] = [num(u.input), num(u.cacheRead), num(u.cacheWrite)];
            totals.output += num(u.output);
            totals.cacheRead += cr;
            totals.cacheWrite += cw;
            totals.cost += num(u.cost?.total);
            if (e.type === "message" && e.message.role === "assistant")
              totals.hit = inp + cr + cw > 0 ? (cr / (inp + cr + cw)) * 100 : undefined;
          }
          const statuses = [...footerData.getExtensionStatuses().entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([, s]) => cleanStatus(theme, s))
            .filter(Boolean);
          return renderFooter(theme, width, {
            cwd: ctx.sessionManager.getCwd(),
            git,
            provider: ctx.model?.provider,
            model: ctx.model?.id ?? ctx.model?.name ?? "no-model",
            effort: ctx.model?.reasoning ? pi.getThinkingLevel() : undefined,
            totals,
            statuses,
          });
        },
      };
    });
    void refreshGit();
  });

  pi.on("agent_end", () => void refreshGit());
  pi.on("tool_execution_end", () => void refreshGit());
  const rerender = () => render?.();
  pi.on("model_select", rerender);
  pi.on("thinking_level_select", rerender);
  pi.on("message_end", rerender);
  pi.on("session_compact", rerender);
  pi.on("session_tree", rerender);
  pi.on("session_shutdown", () => {
    refreshCtx = undefined;
  });
}
