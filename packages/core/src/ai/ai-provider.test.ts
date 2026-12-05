import { describe, expect, it } from "vitest";

import { createAiProvider, isAiProviderId } from "./ai-provider";

describe("AI provider registry", () => {
  it("recognizes supported provider IDs", () => {
    expect(isAiProviderId("openrouter")).toBe(true);
    expect(isAiProviderId("codex")).toBe(true);
    expect(isAiProviderId("unknown")).toBe(false);
  });

  it("creates provider-specific implementations", () => {
    const openrouter = createAiProvider({
      provider: "openrouter",
      apiKey: "test-key",
      model: "test/model",
    });
    const codex = createAiProvider({ provider: "codex", model: "default" });

    expect({ id: openrouter.id, model: openrouter.model }).toEqual({
      id: "openrouter",
      model: "test/model",
    });
    expect({ id: codex.id, model: codex.model }).toEqual({
      id: "codex",
      model: "default",
    });
  });
});
