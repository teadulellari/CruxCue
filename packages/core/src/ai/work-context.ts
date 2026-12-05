import { createHash } from "node:crypto";

import {
  WorkContextSchema,
  WorkContextSourceSchema,
  type WorkContext,
  type WorkContextSource,
} from "../domain/schemas";
import { redactSecrets } from "../privacy/redaction";

export type WorkContextSourceInput =
  | {
      readonly type: "pasted_text";
      readonly label?: string;
      readonly content: string;
    }
  | {
      readonly type: "local_file";
      readonly path: string;
      readonly content: string;
    }
  | {
      readonly type: "external";
      readonly provider: string;
      readonly reference: string;
      readonly title?: string;
      readonly content: string;
    };

export interface WorkContextInput {
  readonly goal?: string;
  readonly sources?: readonly WorkContextSourceInput[];
}

function digest(content: string): string {
  return `sha256:${createHash("sha256").update(content, "utf8").digest("hex")}`;
}

function prepareSource(source: WorkContextSourceInput): WorkContextSource {
  const redacted = redactSecrets(source.content.trim());
  return WorkContextSourceSchema.parse({
    ...source,
    content: redacted.content,
    contentHash: digest(redacted.content),
    redactions: redacted.redactions,
  });
}

export function buildWorkContext(input: WorkContextInput): WorkContext {
  const rawGoal = input.goal?.trim();
  const goal = rawGoal === undefined || rawGoal.length === 0
    ? undefined
    : redactSecrets(rawGoal);
  return WorkContextSchema.parse({
    version: 1,
    ...(goal === undefined ? {} : { goal: goal.content }),
    goalRedactions: goal?.redactions ?? [],
    sources: (input.sources ?? []).map(prepareSource),
  });
}
