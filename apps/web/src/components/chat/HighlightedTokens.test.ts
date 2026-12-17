import { describe, expect, it } from "vite-plus/test";

import { keyedLines } from "./HighlightedTokens";

function tokensOf(...contents: string[]) {
  let offset = 0;
  return contents.map((content) => {
    const token = { content, offset };
    offset += content.length;
    return token;
  });
}

describe("keyedLines", () => {
  it.each([
    "git status\ngit diff",
    "Get-ChildItem\r\nWrite-Output done\r\n",
    "mixed\r\nendings\n\nlone \r stays",
  ])("renders the same text as the source: %j", (code) => {
    // Shiki splits lines on \r?\n and drops the ending from the tokens.
    const lines = code.split(/\r?\n/u).map((line) => tokensOf(line));
    const rendered = keyedLines(code, lines)
      .map(({ tokens, ending }) => tokens.map((token) => token.content).join("") + ending)
      .join("");
    expect(rendered).toBe(code);
  });

  it("keys empty lines apart", () => {
    const code = "a\r\n\r\n\r\nb";
    const keys = keyedLines(
      code,
      code.split(/\r?\n/u).map((line) => tokensOf(line)),
    ).map((line) => line.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
