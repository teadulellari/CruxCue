export type RedactionType =
  | "private_key"
  | "openrouter_api_key"
  | "github_token"
  | "aws_access_key"
  | "assigned_secret";

export interface RedactionSummary {
  readonly type: RedactionType;
  readonly count: number;
}

export interface RedactionResult {
  readonly content: string;
  readonly redactions: readonly RedactionSummary[];
}

const RULES: readonly {
  readonly type: RedactionType;
  readonly pattern: RegExp;
}[] = [
  {
    type: "private_key",
    pattern:
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  {
    type: "openrouter_api_key",
    pattern: /\bsk-or-v1-[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    type: "github_token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  },
  { type: "aws_access_key", pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  {
    type: "assigned_secret",
    pattern:
      /\b(?:password|passwd|secret|token|api[_-]?key)\b\s*([:=])\s*(["']?)[^\s,"';]{8,}\2/gi,
  },
];

export function redactSecrets(input: string): RedactionResult {
  let content = input;
  const redactions: RedactionSummary[] = [];

  for (const rule of RULES) {
    let count = 0;
    content = content.replace(rule.pattern, (match, separator?: string) => {
      if (match.includes("[REDACTED:")) return match;
      count += 1;
      if (rule.type === "assigned_secret" && separator !== undefined) {
        const key = match.slice(0, match.indexOf(separator));
        return `${key}${separator} [REDACTED:${rule.type}]`;
      }
      return `[REDACTED:${rule.type}]`;
    });
    if (count > 0) {
      redactions.push({ type: rule.type, count });
    }
  }

  return { content, redactions };
}
