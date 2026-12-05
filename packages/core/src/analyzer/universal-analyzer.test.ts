import { describe, expect, it } from "vitest";

import {
  detectLanguage,
  discoverRelevantTests,
  extractUniversalSourceChanges,
  isNonBehavioralSupportPath,
  isProbablyBinary,
} from "./universal-analyzer";

describe("universal analyzer", () => {
  it.each([
    ["service.py", "python"],
    ["src/service.ts", "typescript"],
    ["handler.go", "go"],
    ["lib.rs", "rust"],
    ["unknown.custom", "text"],
  ])("detects %s as %s", (file, language) => {
    expect(detectLanguage(file)).toBe(language);
  });

  it("captures a bounded TypeScript region and its lexical function name", () => {
    const source = [
      "export function calculateTotal(quantity: number): number {",
      "  const subtotal = quantity * 10;",
      "  return quantity >= 10 ? subtotal * 0.9 : subtotal;",
      "}",
    ].join("\n");

    expect(
      extractUniversalSourceChanges("src/pricing.ts", source, [
        { start: 3, end: 3 },
      ]),
    ).toEqual([
      expect.objectContaining({
        language: "typescript",
        symbol: "calculateTotal",
        symbolKind: "function",
        analyzer: "universal",
        source,
      }),
    ]);
  });

  it("finds convention-matched tests across common project layouts", () => {
    const changes = extractUniversalSourceChanges(
      "src/pricing.ts",
      "export function calculateTotal() { return 10; }",
      [{ start: 1, end: 1 }],
    );
    expect(
      discoverRelevantTests(changes, [
        {
          file: "src/pricing.test.ts",
          source: "import { calculateTotal } from './pricing';",
        },
      ]),
    ).toEqual([
      expect.objectContaining({ file: "src/pricing.test.ts" }),
    ]);
  });

  it("refuses to turn binary bytes into model evidence", () => {
    expect(isProbablyBinary("PNG\0binary")).toBe(true);
    expect(
      extractUniversalSourceChanges("asset.png", "PNG\0binary", [
        { start: 1, end: 1 },
      ]),
    ).toEqual([]);
  });

  it.each([
    ".playwright-mcp/console-session.log",
    "playwright-report/index.html",
    "coverage/lcov.info",
    "dist/app.js",
    "src/generated.min.js",
  ])("keeps generated artifact %s out of review concepts", (file) => {
    expect(isNonBehavioralSupportPath(file)).toBe(true);
    expect(
      extractUniversalSourceChanges(file, "generated output", [
        { start: 1, end: 1 },
      ]),
    ).toEqual([]);
  });

  it("keeps application source reviewable", () => {
    expect(isNonBehavioralSupportPath("src/auth/session.ts")).toBe(false);
  });

  it.each([".cruxcue.yml", ".cruxcueignore"])(
    "keeps CruxCue control file %s out of application review concepts",
    (file) => {
      expect(isNonBehavioralSupportPath(file)).toBe(true);
      expect(
        extractUniversalSourceChanges(file, "version: 1", [
          { start: 1, end: 1 },
        ]),
      ).toEqual([]);
    },
  );
});
