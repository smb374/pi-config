import { expect, test } from "bun:test";
import { parse } from "./parse.ts";

test("parse skips comments and blank lines", () => {
  expect(parse("# c\n\nA=1\n  # x")).toEqual({ A: "1" });
});

test("parse strips export prefix", () => {
  expect(parse("export FOO=bar")).toEqual({ FOO: "bar" });
});

test("parse keeps single-quoted values literal", () => {
  expect(parse("A='x \\n $B'")).toEqual({ A: "x \\n $B" });
});

test("parse unescapes double-quoted values", () => {
  expect(parse('A="l1\\nl2 \\"q\\""')).toEqual({ A: 'l1\nl2 "q"' });
});

test("parse keeps = inside values", () => {
  expect(parse("URL=a=b=c")).toEqual({ URL: "a=b=c" });
});

test("parse does not expand variables", () => {
  const braced = `\${HOME}`;
  expect(parse(`A=$HOME\nB=${braced}\nC=$(id)`)).toEqual({ A: "$HOME", B: braced, C: "$(id)" });
});

test("parse skips malformed lines", () => {
  expect(parse("NOEQUALS\n=novalue\n1BAD KEY=x\nOK=1")).toEqual({ OK: "1" });
});

test("parse skips unterminated quoted values", () => {
  expect(parse("A=\"open\nB='x\nOK=1")).toEqual({ OK: "1" });
});

test("parse skips double-quoted values ending in an escaped quote", () => {
  expect(parse('A="open\\"\nOK=1')).toEqual({ OK: "1" });
  expect(parse('A="slash\\\\"')).toEqual({ A: "slash\\" });
});

test("parse keeps a __proto__ key", () => {
  expect(Object.entries(parse("__proto__=literal"))).toEqual([["__proto__", "literal"]]);
});
