import { createHash } from "node:crypto";
import { join } from "node:path";

import { z } from "zod";

import {
  Sha256DigestSchema,
  type QuestionContextPackage,
} from "../domain/schemas";
import { captureChangeIdentity } from "../git/change-identity";
import { runGit } from "../git/git-command";
import type { RepositoryPolicy } from "../receipt/repository-policy";
import { readVersionedJson, writeVersionedJson } from "../storage/versioned-json-store";

const REDACTION_POLICY_VERSION = "secret-redaction-v1";
const CONSENT_RECORD_TYPE = "remote-provider-consent";

export const RemoteProviderConsentSchema = z
  .object({
    version: z.literal(1),
    repositoryId: Sha256DigestSchema,
    provider: z.string().min(1),
    privacyPolicyHash: Sha256DigestSchema,
    payloadProfileHash: Sha256DigestSchema.optional(),
    acceptedAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type RemoteProviderConsent = z.infer<
  typeof RemoteProviderConsentSchema
>;

export class RemoteProviderConsentNotFoundError extends Error {
  constructor(readonly provider: string) {
    super(`No remote-context consent is stored for provider ${provider}.`);
    this.name = "RemoteProviderConsentNotFoundError";
  }
}

export interface RemoteProviderConsentStatus {
  readonly valid: boolean;
  readonly reasons: readonly (
    | "missing_consent"
    | "repository_changed"
    | "provider_changed"
    | "privacy_policy_changed"
  )[];
  readonly consent?: RemoteProviderConsent;
}

export function computePrivacyPolicyHash(
  provider: string,
  ignoredPaths: readonly string[],
): string {
  const canonical = JSON.stringify({
    version: 1,
    provider,
    providerResponseStorageRequested: false,
    redactionPolicy: REDACTION_POLICY_VERSION,
    ignoredPaths: [...new Set(ignoredPaths)].sort(),
  });
  return Sha256DigestSchema.parse(
    `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`,
  );
}

export function computePayloadProfileHash(
  context: QuestionContextPackage,
): string {
  const sensitivePathClasses = [
    ...new Set(
      context.snippets.flatMap((snippet) => {
        const path = snippet.file.toLowerCase();
        if (/(?:^|\/)\.env(?:\.|$)/u.test(path)) return ["environment"];
        if (/application[^/]*\.(?:ya?ml|properties)$/u.test(path)) {
          return ["application_configuration"];
        }
        if (/(?:^|\/)(?:security|payment)(?:\/|$)/u.test(path)) {
          return ["sensitive_domain"];
        }
        if (/(?:migration|migrations)(?:\/|$)/u.test(path)) {
          return ["database_migration"];
        }
        return [];
      }),
    ),
  ].sort();
  const redactionTypes = [
    ...new Set(
      context.snippets.flatMap((snippet) =>
        snippet.redactions.map((redaction) => redaction.type),
      ),
    ),
  ].sort();
  const canonical = JSON.stringify({
    version: 2,
    sensitivePathClasses,
    redactionTypes,
  });
  return Sha256DigestSchema.parse(
    `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`,
  );
}

function providerFileName(provider: string): string {
  return `${createHash("sha256").update(provider, "utf8").digest("hex")}.json`;
}

async function consentPath(
  workingDirectory: string,
  provider: string,
): Promise<string> {
  const directory = await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/remote-consents",
    ],
    { cwd: workingDirectory },
  );
  return join(directory, providerFileName(provider));
}

export async function loadRemoteProviderConsent(
  workingDirectory: string,
  provider: string,
): Promise<RemoteProviderConsent> {
  const path = await consentPath(workingDirectory, provider);
  try {
    return await readVersionedJson(
      path,
      CONSENT_RECORD_TYPE,
      RemoteProviderConsentSchema,
    );
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") {
      throw new RemoteProviderConsentNotFoundError(provider);
    }
    throw error;
  }
}

export async function saveRemoteProviderConsent(
  workingDirectory: string,
  provider: string,
  policy: RepositoryPolicy,
  acceptedAt = new Date(),
  context?: QuestionContextPackage,
): Promise<RemoteProviderConsent> {
  const identity = await captureChangeIdentity(workingDirectory);
  const consent = RemoteProviderConsentSchema.parse({
    version: 1,
    repositoryId: identity.repositoryId,
    provider,
    privacyPolicyHash: computePrivacyPolicyHash(
      provider,
      policy.ignoredPaths,
    ),
    ...(context === undefined
      ? {}
      : { payloadProfileHash: computePayloadProfileHash(context) }),
    acceptedAt: acceptedAt.toISOString(),
  });
  await writeVersionedJson(
    await consentPath(identity.repositoryRoot, provider),
    CONSENT_RECORD_TYPE,
    consent,
  );
  return consent;
}

export async function checkRemoteProviderConsent(
  workingDirectory: string,
  provider: string,
  policy: RepositoryPolicy,
  _context?: QuestionContextPackage,
): Promise<RemoteProviderConsentStatus> {
  const identity = await captureChangeIdentity(workingDirectory);
  let consent: RemoteProviderConsent;
  try {
    consent = await loadRemoteProviderConsent(identity.repositoryRoot, provider);
  } catch (error) {
    if (error instanceof RemoteProviderConsentNotFoundError) {
      return { valid: false, reasons: ["missing_consent"] };
    }
    throw error;
  }
  const reasons: RemoteProviderConsentStatus["reasons"][number][] = [];
  if (consent.repositoryId !== identity.repositoryId) {
    reasons.push("repository_changed");
  }
  if (consent.provider !== provider) reasons.push("provider_changed");
  if (
    consent.privacyPolicyHash !==
    computePrivacyPolicyHash(provider, policy.ignoredPaths)
  ) {
    reasons.push("privacy_policy_changed");
  }
  return { valid: reasons.length === 0, reasons, consent };
}
