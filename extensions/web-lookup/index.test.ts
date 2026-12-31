import { expect, test } from "bun:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import register from "./index";

test("web_fetch gives fetch guidance without overriding search", () => {
  const tools: ToolDefinition[] = [];
  register({
    registerTool: (tool: ToolDefinition) => {
      tools.push(tool);
    },
  } as ExtensionAPI);
  expect(tools[0].name).toBe("web_fetch");
  expect(tools[0].promptGuidelines).toEqual([
    "To read a known URL, use web_fetch first.",
    "If web_fetch cannot retrieve the content, use another available fetch tool.",
  ]);
});
