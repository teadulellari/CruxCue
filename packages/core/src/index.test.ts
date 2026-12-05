import { describe, expect, it } from "vitest";

import { PRODUCT_INFO } from "./index";

describe("PRODUCT_INFO", () => {
  it("exposes the product identity shared by every client", () => {
    expect(PRODUCT_INFO).toEqual({
      name: "CruxCue",
      version: "0.4.23",
      tagline: "Don't ship code you cannot explain.",
    });
  });
});
