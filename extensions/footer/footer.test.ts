import { expect, test } from "bun:test";
import type { Theme } from "@earendil-works/pi-coding-agent";

import { cleanStatus, fmtTokens, renderFooter, shortenPath } from "./index.ts";

const plainTheme = { fg: (_color: string, text: string) => text } as unknown as Theme;

test("fmtTokens", () => {
  expect([999, 1500, 12_345, 1_234_567].map(fmtTokens)).toEqual(["999", "1.5k", "12k", "1.2M"]);
});

test("shortenPath trims parent dirs to 1 char (2 if dot-prefixed) and keeps basename", () => {
  const home = "/home/user";
  expect(shortenPath("/home/user", home)).toBe("~");
  expect(shortenPath("/", home)).toBe("/");
  expect(shortenPath("/home/user/agent", home)).toBe("~/agent");
  expect(shortenPath("/home/user/.pi/agent", home)).toBe("~/.p/agent");
  expect(shortenPath("/home/user/work/canonical/pi-agent", home)).toBe("~/w/c/pi-agent");
  expect(shortenPath("/home/other/.config/nvim", home)).toBe("/h/o/.c/nvim");
  expect(shortenPath("/home/user/.pi/agent/", home)).toBe("~/.p/agent");
});

test("cleanStatus drops separators at both ends, keeps inner ones and colours", () => {
  for (const sep of ["|", "│", "┃", "¦", "·"]) {
    expect(cleanStatus(plainTheme, `${sep} a ${sep} b ${sep}`)).toBe(`a ${sep} b`);
  }
  expect(cleanStatus(plainTheme, "│ | today")).toBe("today");
  expect(cleanStatus(plainTheme, " │ ")).toBe("");
  expect(cleanStatus(plainTheme, "\x1b[2m│\x1b[22m today")).toBe("\x1b[2m\x1b[22mtoday\x1b[0m");
});

test("renderFooter aligns 2-space padding, omits branch, formats model string, and places statuses on L1", () => {
  const home = process.env.HOME ?? "/home/user";
  const lines = renderFooter(plainTheme, 100, {
    cwd: `${home}/.pi/agent`,
    git: {
      detached: false,
      counts: [
        ["!", 2, "warning"],
        ["?", 1, "muted"],
      ],
      ahead: 1,
      behind: 0,
      worktree: "wt1",
    },
    provider: "github-copilot",
    model: "claude-sonnet-5.5",
    effort: "medium",
    totals: { output: 12_000, cacheRead: 9_000, cacheWrite: 500, cost: 0.042, hit: 94.2 },
    statuses: ["fff", "perm:ask"],
  });

  expect(lines).toHaveLength(2);
  for (const line of lines) {
    expect(line).toHaveLength(100);
    expect(line.startsWith("  ")).toBe(true);
    expect(line.endsWith("  ")).toBe(true);
  }
  expect(lines[0]).toContain("@ ~/.p/agent");
  expect(lines[0]).toContain("[!2 ?1 ^1]");
  expect(lines[0]).toContain("w wt1");
  expect(lines[0]).toContain("& fff | perm:ask");
  expect(lines[1]).toContain("M github-copilot/claude-sonnet-5.5:medium");
  expect(lines[1]).toContain("↓ 12k | c 94.2% | $ 0.042");
  expect(lines[1]).not.toContain("↑");
});

test("renderFooter handles detached HEAD, effort off, no provider, narrow model fallback, and L3 status wrap", () => {
  const detached = renderFooter(plainTheme, 60, {
    cwd: "/tmp/work/repo",
    git: { detached: true, counts: [], ahead: 0, behind: 0 },
    provider: "github-copilot",
    model: "claude-sonnet-5.5",
    effort: "off",
    totals: { output: 500, cacheRead: 0, cacheWrite: 0, cost: 0 },
    statuses: ["very-long-status-one", "very-long-status-two"],
  });

  expect(detached).toHaveLength(3);
  for (const line of detached) {
    expect(line).toHaveLength(60);
    expect(line.startsWith("  ")).toBe(true);
    expect(line.endsWith("  ")).toBe(true);
  }
  expect(detached[0]).toContain("* HEAD");
  expect(detached[1]).toContain("M github-copilot/claude-sonnet-5.5");
  expect(detached[1]).not.toContain(":off");
  expect(detached[2]?.trim()).toBe("& very-long-status-one | very-long-status-two");

  const narrow = renderFooter(plainTheme, 56, {
    cwd: "/tmp/repo",
    provider: "github-copilot",
    model: "claude-sonnet-5.5",
    effort: "high",
    totals: { output: 12_000, cacheRead: 1_000, cacheWrite: 0, cost: 0.01, hit: 80 },
    statuses: [],
  });
  expect(narrow[1]).toContain("M claude-sonnet-5.5:high");
  expect(narrow[1]).not.toContain("github-copilot/");
});
