import { expect, it } from "vitest";
import { conflictingExtension } from "./installation-conflict";
it("detects the old product without blocking the current or unrelated extensions", () => {
  expect(conflictingExtension(["teatosun.cruxcue", "vscode.git"])).toBeUndefined();
  expect(conflictingExtension(["teatosun.cruxcue", "teadulellari.vibecheck-change-awareness"])).toBe("teadulellari.vibecheck-change-awareness");
});
