import { createHash } from "node:crypto";
import { z } from "zod";

import { Sha256DigestSchema } from "../domain/schemas";

export const EnforcementPolicySchema = z
  .object({
    version: z.literal(1),
    changeBinding: z.literal("base-and-index-tree"),
    requiredBlockingQuestions: z.number().int().positive(),
    requireAllBlockingQuestionsPassed: z.boolean(),
    requireCriticalQuestionsPassed: z.boolean(),
    receiptTtlMinutes: z.number().int().min(1).max(10_080),
    highRiskPaths: z.array(z.string().min(1)).max(200),
    lowRiskBlockingQuestions: z.number().int().min(0).max(1),
    mediumRiskBlockingQuestions: z.number().int().min(1).max(2),
    highRiskBlockingQuestions: z.number().int().min(2).max(3),
    pushGateEnabled: z.boolean(),
    requireBranchSummaryForHighRisk: z.boolean(),
  })
  .strict();

export type EnforcementPolicy = z.infer<typeof EnforcementPolicySchema>;

export const DEFAULT_ENFORCEMENT_POLICY: EnforcementPolicy = Object.freeze({
  version: 1,
  changeBinding: "base-and-index-tree",
  requiredBlockingQuestions: 1,
  requireAllBlockingQuestionsPassed: true,
  requireCriticalQuestionsPassed: true,
  receiptTtlMinutes: 1_440,
  highRiskPaths: [
    "**/auth/**",
    "**/migration/**",
    "**/migrations/**",
    "**/payment/**",
    "**/security/**",
    "src/main/java/**/payment/**",
    "src/main/java/**/security/**",
    "src/main/resources/db/migration/**",
  ],
  lowRiskBlockingQuestions: 0,
  mediumRiskBlockingQuestions: 1,
  highRiskBlockingQuestions: 2,
  pushGateEnabled: true,
  requireBranchSummaryForHighRisk: false,
});

export function computePolicyHash(
  policy: EnforcementPolicy = DEFAULT_ENFORCEMENT_POLICY,
): string {
  const validated = EnforcementPolicySchema.parse(policy);
  const canonical = JSON.stringify({
    version: validated.version,
    changeBinding: validated.changeBinding,
    requiredBlockingQuestions: validated.requiredBlockingQuestions,
    requireAllBlockingQuestionsPassed:
      validated.requireAllBlockingQuestionsPassed,
    requireCriticalQuestionsPassed: validated.requireCriticalQuestionsPassed,
    receiptTtlMinutes: validated.receiptTtlMinutes,
    highRiskPaths: [...validated.highRiskPaths].sort(),
    lowRiskBlockingQuestions: validated.lowRiskBlockingQuestions,
    mediumRiskBlockingQuestions: validated.mediumRiskBlockingQuestions,
    highRiskBlockingQuestions: validated.highRiskBlockingQuestions,
    pushGateEnabled: validated.pushGateEnabled,
    requireBranchSummaryForHighRisk:
      validated.requireBranchSummaryForHighRisk,
  });
  return Sha256DigestSchema.parse(
    `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`,
  );
}

export function requiredBlockingQuestionsForRisk(
  policy: EnforcementPolicy,
  riskLevel: "low" | "medium" | "high",
): number {
  if (riskLevel === "low") return policy.lowRiskBlockingQuestions;
  const riskRequirement =
    riskLevel === "high"
      ? policy.highRiskBlockingQuestions
      : riskLevel === "medium"
        ? policy.mediumRiskBlockingQuestions
        : policy.lowRiskBlockingQuestions;
  return Math.max(policy.requiredBlockingQuestions, riskRequirement);
}
