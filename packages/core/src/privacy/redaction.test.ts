import { describe, expect, it } from "vitest";

import { redactSecrets } from "./redaction";

describe("redactSecrets", () => {
  it("redacts supported credentials while preserving ordinary code", () => {
    const result = redactSecrets(
      'String apiKey = "sk-or-v1-abcdefghijklmnopqrstuvwxyz123456";\n' +
        'String cache = "users";\n' +
        "token: super-secret-value\n",
    );

    expect(result.content).not.toContain("abcdefghijklmnopqrstuvwxyz123456");
    expect(result.content).not.toContain("super-secret-value");
    expect(result.content).toContain('String cache = "users";');
    expect(result.redactions).toEqual([
      { type: "openrouter_api_key", count: 1 },
      { type: "assigned_secret", count: 1 },
    ]);
  });
});
