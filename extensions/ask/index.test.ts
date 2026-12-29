import { expect, mock, test } from "bun:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import ask from "./index.ts";

test("reports the session as blocked on the first question while the dialog waits", async () => {
  const registerTool = mock();
  ask({ registerTool, on: mock() } as unknown as ExtensionAPI);
  const custom = mock(async () => undefined);
  const options = [
    { label: "A", description: "a" },
    { label: "B", description: "b" },
  ];
  const questions = [{ question: "Which one?", header: "Pick", options }];

  await registerTool.mock.calls[0]?.[0].execute("id", { questions }, undefined, undefined, {
    mode: "tui",
    ui: { custom },
  });

  expect(custom).toHaveBeenCalledWith(expect.any(Function), {
    blocked: { kind: "question", message: "Which one?" },
  });
});
