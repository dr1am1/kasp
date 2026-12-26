import { parseStrictUtcTimestamp } from "../baseline/time.js";
import { parseStrictImportJson } from "../io/import.js";
import {
  NEUTRAL_DRAFT_PAYLOAD_ADAPTER_VERSION,
  NEUTRAL_DRAFT_SOURCE_DOCUMENT_VERSION,
} from "../io/profile.js";
import type { ReconcileScopeEvidence } from "../reconcile/types.js";
import type { ReviewDataOrigin } from "../review/output.js";
import {
  CAPABILITY_CONSTRAINT_IDS,
  type CapabilityConstraintId,
  type CapabilityEvidence,
  type ConstraintClass,
  type DraftInput,
  type MappingStatus,
  type PaymentSource,
  type PaymentSourceEvidence,
  type PolicyInput,
  type PolicyTrustStatus,
  type ReviewOptions,
} from "../rules/types.js";
import type { SchemaBundle } from "../schema.js";
import { cliIssue, type CliIssue, type CliIssueDetails } from "./errors.js";

export const REVIEW_INPUT_VERSION = "kasp.cli-review.v1" as const;
export const RECONCILE_INPUT_VERSION = "kasp.cli-reconcile.v1" as const;
export const CLI_MAX_PAGES = 32;
export const CLI_MAX_OPTION_ENTRIES = 32;

export const CLI_REQUEST_LIMITS = Object.freeze({
  maxPages: CLI_MAX_PAGES,
  maxOptionEntries: CLI_MAX_OPTION_ENTRIES,
} as const);

const TARGET_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/u;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const EVIDENCE_PATH_PATTERN = /^\/[^\s]*$/u;
const CONTROL_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const DATA_ORIGINS: readonly ReviewDataOrigin[] = Object.freeze([
  "synthetic",
  "public_source",
  "user_provided_redacted",
  "derived",
  "unknown",
]);

const PAYMENT_SOURCES: readonly PaymentSource[] = Object.freeze([
  "allowance",
  "separate_session",
  "other",
  "undetermined",
]);

const CONSTRAINT_CLASSES: readonly ConstraintClass[] = Object.freeze([
  "enforced",
  "recorded_only",
  "local_only",
  "unknown_for_version",
]);

const REVIEW_KEYS = [
  "inputVersion",
  "asOf",
  "expectedTargetVersion",
  "dataOrigin",
  "policy",
  "draft",
  "reviewOptions",
] as const;
const REVIEW_REQUIRED_KEYS = [
  "inputVersion",
  "asOf",
  "expectedTargetVersion",
  "dataOrigin",
  "policy",
  "draft",
] as const;

const RECONCILE_KEYS = [
  "inputVersion",
  "asOf",
  "expectedTargetVersion",
  "official",
  "claim",
  "draft",
  "policy",
  "activityPages",
  "scope",
] as const;
const RECONCILE_REQUIRED_KEYS = [
  "inputVersion",
  "asOf",
  "expectedTargetVersion",
  "activityPages",
] as const;

const REVIEW_OPTIONS_KEYS = [
  "capabilityEvidence",
  "paymentSourceEvidence",
] as const;
const CAPABILITY_EVIDENCE_KEYS = [
  "constraintId",
  "targetVersion",
  "constraintClass",
  "reason",
  "sourceRef",
] as const;
const CAPABILITY_SOURCE_REF_KEYS = ["sourceId", "locator"] as const;
const PAYMENT_EVIDENCE_KEYS = [
  "reportedSource",
  "observedAt",
  "sourceRef",
] as const;
const PAYMENT_SOURCE_REF_KEYS = ["sourceId", "evidencePath"] as const;

const SCOPE_KEYS = [
  "targetVersion",
  "serviceIds",
  "sessionIds",
  "assetBindings",
  "timeWindow",
] as const;
const ASSET_BINDING_KEYS = [
  "currency",
  "chain",
  "assetId",
  "decimals",
] as const;
const TIME_WINDOW_KEYS = ["from", "to"] as const;

const POLICY_TIME_LIMITATION =
  "Policy effective period does not cover asOf; policy trust was not accepted.";
const POLICY_OBSERVED_FUTURE_LIMITATION =
  "Policy trusted-copy observation time is later than asOf; trusted-copy evidence was not accepted.";
const POLICY_USER_CONFIRMATION_LIMITATION =
  "Policy user confirmation is absent; present trusted-copy fields were not accepted as confirmed trust.";
const PAYMENT_EVIDENCE_FUTURE_LIMITATION =
  "Payment source evidence observed after asOf was excluded; it cannot prove or contradict the draft.";

export interface ReviewCliRequest {
  readonly inputVersion: typeof REVIEW_INPUT_VERSION;
  readonly asOf: string;
  readonly expectedTargetVersion: string;
  readonly dataOrigin: ReviewDataOrigin;
  readonly policy: PolicyInput;
  readonly draft: DraftInput;
  readonly reviewOptions: ReviewOptions;
  readonly reviewLimitations: readonly string[];
}

export interface ReconcileCliRequest {
  readonly inputVersion: typeof RECONCILE_INPUT_VERSION;
  readonly asOf: string;
  readonly expectedTargetVersion: string;
  readonly activityPages: readonly unknown[];
  readonly official?: unknown;
  readonly claim?: unknown;
  readonly draft?: unknown;
  readonly policy?: unknown;
  readonly scope?: ReconcileScopeEvidence;
}

export type CliRequestResult<T> =
  | { readonly status: "ok"; readonly request: T }
  | {
      readonly status: "unsupported_input";
      readonly issues: readonly CliIssue[];
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function childPath(base: string, segment: string): string {
  return base === "/" || base === "" ? `/${segment}` : `${base}/${segment}`;
}

function makeDetails(issue: {
  readonly limit?: number;
  readonly length?: number;
}): CliIssueDetails {
  const details: { limit?: number; length?: number } = {};
  if (issue.limit !== undefined) {
    details.limit = issue.limit;
  }
  if (issue.length !== undefined) {
    details.length = issue.length;
  }
  return details;
}

function fail<T>(
  issues: readonly CliIssue[],
): CliRequestResult<T> {
  return Object.freeze({
    status: "unsupported_input" as const,
    issues: Object.freeze([...issues]),
  });
}

function parseJsonRecord(
  input: string | Uint8Array,
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly issues: readonly CliIssue[] } {
  const parsed = parseStrictImportJson(input);
  if (parsed.status !== "ok") {
    return {
      ok: false,
      issues: Object.freeze(
        parsed.issues.map((issue) =>
          cliIssue(issue.code, issue.path, makeDetails(issue)),
        ),
      ),
    };
  }
  if (!isRecord(parsed.value)) {
    return {
      ok: false,
      issues: Object.freeze([cliIssue("INVALID_ENVELOPE", "/")]),
    };
  }
  return { ok: true, value: parsed.value };
}

function checkAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): CliIssue | undefined {
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
  return unknown.length > 0 ? cliIssue("UNKNOWN_FIELD", path) : undefined;
}

function checkRequiredKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  path: string,
): CliIssue | undefined {
  for (const key of required) {
    if (!hasOwn(record, key) || record[key] === undefined) {
      return cliIssue("INVALID_ENVELOPE", childPath(path, key));
    }
  }
  return undefined;
}

function validTargetVersion(value: unknown): value is string {
  return typeof value === "string" && TARGET_VERSION_PATTERN.test(value);
}

function validText(
  value: unknown,
  maxLength: number,
): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    !CONTROL_TEXT.test(value)
  );
}

function invalidField(
  path: string,
  limit?: number,
): CliIssue {
  const details: CliIssueDetails = limit === undefined ? {} : { limit };
  return cliIssue("CLI_FIELD_INVALID", path, details);
}

function validateDocument(
  value: unknown,
  expected: {
    readonly kind: string;
    readonly schemaVersion: string;
  },
  schema: SchemaBundle,
  path: string,
):
  | { readonly ok: true; readonly record: Record<string, unknown> }
  | { readonly ok: false; readonly issue: CliIssue } {
  if (!isRecord(value)) {
    return {
      ok: false,
      issue: cliIssue("CLI_DOCUMENT_SCHEMA_INVALID", path),
    };
  }
  if (value["schemaVersion"] !== expected.schemaVersion) {
    return {
      ok: false,
      issue: cliIssue("DOCUMENT_VERSION_UNSUPPORTED", childPath(path, "schemaVersion")),
    };
  }
  if (value["kind"] !== expected.kind) {
    return {
      ok: false,
      issue: cliIssue("CLI_DOCUMENT_KIND_UNSUPPORTED", childPath(path, "kind")),
    };
  }
  const validation = schema.validate(value);
  if (!validation.valid) {
    const unknownField = validation.issues.some(
      (issue) => issue.keyword === "additionalProperties",
    );
    return {
      ok: false,
      issue: unknownField
        ? cliIssue("UNKNOWN_FIELD", path)
        : cliIssue("CLI_DOCUMENT_SCHEMA_INVALID", path),
    };
  }
  return { ok: true, record: value };
}

function checkTargetVersion(
  record: Record<string, unknown>,
  expectedTargetVersion: string,
  path: string,
): CliIssue | undefined {
  return record["targetVersion"] === expectedTargetVersion
    ? undefined
    : cliIssue("TARGET_VERSION_MISMATCH", childPath(path, "targetVersion"));
}

function checkDataOrigin(
  record: Record<string, unknown>,
  requestOrigin: ReviewDataOrigin,
  path: string,
): CliIssue | undefined {
  if (record["dataOrigin"] !== requestOrigin) {
    return cliIssue("PROVENANCE_MISMATCH", childPath(path, "dataOrigin"));
  }
  return undefined;
}

function checkDraftAdapterVersions(
  record: Record<string, unknown>,
  path: string,
): CliIssue | undefined {
  const adapter = record["adapter"];
  if (!isRecord(adapter)) {
    return undefined;
  }
  const adapterPath = childPath(path, "adapter");
  if (adapter["adapterVersion"] !== NEUTRAL_DRAFT_PAYLOAD_ADAPTER_VERSION) {
    return cliIssue(
      "PAYLOAD_ADAPTER_UNSUPPORTED",
      childPath(adapterPath, "adapterVersion"),
    );
  }
  if (
    adapter["sourceDocumentVersion"] !==
    NEUTRAL_DRAFT_SOURCE_DOCUMENT_VERSION
  ) {
    return cliIssue(
      "DOCUMENT_VERSION_UNSUPPORTED",
      childPath(adapterPath, "sourceDocumentVersion"),
    );
  }
  return undefined;
}

function toPolicyInput(
  record: Record<string, unknown>,
  expectedTargetVersion: string,
  trustStatus: PolicyTrustStatus,
): PolicyInput {
  const budget = record["budgetLimits"] as Record<string, unknown>;
  const sourcePolicy = record["paymentSourcePolicy"] as Record<string, unknown>;
  return Object.freeze({
    policyId: record["policyId"] as string,
    targetVersion: expectedTargetVersion,
    trustStatus,
    budgetLimits: Object.freeze({
      currency: budget["currency"] as string,
      perCallLimit: budget["perCallLimit"] as string,
      totalLimit: budget["totalLimit"] as string,
    }),
    ttlLimitSeconds: record["ttlLimitSeconds"] as number,
    paymentSourcePolicy: Object.freeze({
      preferred: sourcePolicy["preferred"] as PaymentSource,
      disallowed: Object.freeze([
        ...(sourcePolicy["disallowed"] as readonly (
          | "allowance"
          | "separate_session"
          | "other"
        )[]),
      ]),
    }),
  });
}

interface PolicyTimeAssessment {
  readonly trustStatus: PolicyTrustStatus;
  readonly limitations: readonly string[];
}

function assessPolicyTimeAndTrust(
  record: Record<string, unknown>,
  asOfMs: number,
):
  | { readonly ok: true; readonly assessment: PolicyTimeAssessment }
  | { readonly ok: false; readonly issue: CliIssue } {
  const effectiveFromMs = parseStrictUtcTimestamp(record["effectiveFrom"]);
  if (effectiveFromMs === undefined) {
    return {
      ok: false,
      issue: cliIssue("AS_OF_INVALID", "/policy/effectiveFrom"),
    };
  }
  let expiresAtMs: number | undefined;
  if (record["expiresAt"] !== undefined) {
    expiresAtMs = parseStrictUtcTimestamp(record["expiresAt"]);
    if (expiresAtMs === undefined) {
      return {
        ok: false,
        issue: cliIssue("AS_OF_INVALID", "/policy/expiresAt"),
      };
    }
  }
  const trust = record["trust"] as Record<string, unknown>;
  let trustedObservedAtMs: number | undefined;
  if (trust["trustedCopyObservedAt"] !== undefined) {
    trustedObservedAtMs = parseStrictUtcTimestamp(
      trust["trustedCopyObservedAt"],
    );
    if (trustedObservedAtMs === undefined) {
      return {
        ok: false,
        issue: cliIssue(
          "AS_OF_INVALID",
          "/policy/trust/trustedCopyObservedAt",
        ),
      };
    }
  }

  const limitations: string[] = [];
  const periodCoversAsOf =
    effectiveFromMs <= asOfMs &&
    (expiresAtMs === undefined || asOfMs < expiresAtMs);
  if (!periodCoversAsOf) {
    limitations.push(POLICY_TIME_LIMITATION);
  }
  const trustedObservedAtIsPast =
    trustedObservedAtMs === undefined || trustedObservedAtMs <= asOfMs;
  if (!trustedObservedAtIsPast) {
    limitations.push(POLICY_OBSERVED_FUTURE_LIMITATION);
  }
  const userConfirmed = trust["userConfirmed"] === true;
  if (trust["trustedCopyStatus"] === "present" && !userConfirmed) {
    limitations.push(POLICY_USER_CONFIRMATION_LIMITATION);
  }

  let trustStatus: PolicyTrustStatus;
  if (trust["source"] === "unknown") {
    trustStatus = "unknown";
  } else if (
    trust["trustedCopyStatus"] === "present" &&
    trust["source"] === "user_supplied_outside_kasp" &&
    userConfirmed &&
    periodCoversAsOf &&
    trustedObservedAtIsPast
  ) {
    trustStatus = "trusted_copy_present";
  } else {
    trustStatus = "unverified";
  }
  return {
    ok: true,
    assessment: Object.freeze({
      trustStatus,
      limitations: Object.freeze(limitations),
    }),
  };
}

function toDraftInput(
  record: Record<string, unknown>,
  expectedTargetVersion: string,
): DraftInput {
  const adapter = record["adapter"] as Record<string, unknown>;
  const terms = record["proposedTerms"] as Record<string, unknown>;
  return Object.freeze({
    sourceType: "unapproved_draft" as const,
    baselineEligible: false as const,
    targetVersion: expectedTargetVersion,
    adapter: Object.freeze({
      adapterVersion: adapter["adapterVersion"] as string,
      sourceDocumentVersion: adapter["sourceDocumentVersion"] as string,
      mappingStatus: adapter["mappingStatus"] as MappingStatus,
    }),
    proposedTerms: Object.freeze({
      currency: terms["currency"] as string,
      perCallLimit: terms["perCallLimit"] as string,
      totalLimit: terms["totalLimit"] as string,
      ttlSeconds: terms["ttlSeconds"] as number,
      paymentSource: terms["paymentSource"] as PaymentSource,
    }),
  });
}

function parseCapabilityEvidence(
  value: unknown,
  index: number,
  expectedTargetVersion: string,
):
  | { readonly ok: true; readonly value: CapabilityEvidence }
  | { readonly ok: false; readonly issue: CliIssue } {
  const path = `/reviewOptions/capabilityEvidence/${index}`;
  if (!isRecord(value)) {
    return { ok: false, issue: invalidField(path) };
  }
  const unknown = checkAllowedKeys(value, CAPABILITY_EVIDENCE_KEYS, path);
  if (unknown !== undefined) {
    return { ok: false, issue: unknown };
  }
  const missing = checkRequiredKeys(value, CAPABILITY_EVIDENCE_KEYS, path);
  if (missing !== undefined) {
    return { ok: false, issue: missing };
  }
  if (value["targetVersion"] !== expectedTargetVersion) {
    return {
      ok: false,
      issue: cliIssue(
        "TARGET_VERSION_MISMATCH",
        childPath(path, "targetVersion"),
      ),
    };
  }
  const constraintId = value["constraintId"];
  if (
    typeof constraintId !== "string" ||
    !CAPABILITY_CONSTRAINT_IDS.includes(constraintId as CapabilityConstraintId)
  ) {
    return {
      ok: false,
      issue: invalidField(childPath(path, "constraintId")),
    };
  }
  const constraintClass = value["constraintClass"];
  if (
    typeof constraintClass !== "string" ||
    !CONSTRAINT_CLASSES.includes(constraintClass as ConstraintClass)
  ) {
    return {
      ok: false,
      issue: invalidField(childPath(path, "constraintClass")),
    };
  }
  if (
    constraintId === "taskSummary" &&
    constraintClass === "enforced"
  ) {
    return {
      ok: false,
      issue: invalidField(childPath(path, "constraintClass")),
    };
  }
  if (!validText(value["reason"], 512)) {
    return {
      ok: false,
      issue: invalidField(childPath(path, "reason"), 512),
    };
  }
  const sourceRef = value["sourceRef"];
  const sourcePath = childPath(path, "sourceRef");
  if (!isRecord(sourceRef)) {
    return { ok: false, issue: invalidField(sourcePath) };
  }
  const unknownSource = checkAllowedKeys(
    sourceRef,
    CAPABILITY_SOURCE_REF_KEYS,
    sourcePath,
  );
  if (unknownSource !== undefined) {
    return { ok: false, issue: unknownSource };
  }
  const missingSource = checkRequiredKeys(
    sourceRef,
    CAPABILITY_SOURCE_REF_KEYS,
    sourcePath,
  );
  if (missingSource !== undefined) {
    return { ok: false, issue: missingSource };
  }
  if (!validText(sourceRef["sourceId"], 128)) {
    return {
      ok: false,
      issue: invalidField(childPath(sourcePath, "sourceId"), 128),
    };
  }
  if (!validText(sourceRef["locator"], 256)) {
    return {
      ok: false,
      issue: invalidField(childPath(sourcePath, "locator"), 256),
    };
  }
  return {
    ok: true,
    value: Object.freeze({
      constraintId: constraintId as CapabilityConstraintId,
      targetVersion: expectedTargetVersion,
      constraintClass: constraintClass as ConstraintClass,
      reason: value["reason"] as string,
      sourceRef: Object.freeze({
        sourceId: sourceRef["sourceId"] as string,
        locator: sourceRef["locator"] as string,
      }),
    }),
  };
}

function parsePaymentSourceEvidence(
  value: unknown,
  index: number,
):
  | { readonly ok: true; readonly value: PaymentSourceEvidence }
  | { readonly ok: false; readonly issue: CliIssue } {
  const path = `/reviewOptions/paymentSourceEvidence/${index}`;
  if (!isRecord(value)) {
    return { ok: false, issue: invalidField(path) };
  }
  const unknown = checkAllowedKeys(value, PAYMENT_EVIDENCE_KEYS, path);
  if (unknown !== undefined) {
    return { ok: false, issue: unknown };
  }
  const missing = checkRequiredKeys(value, PAYMENT_EVIDENCE_KEYS, path);
  if (missing !== undefined) {
    return { ok: false, issue: missing };
  }
  const reportedSource = value["reportedSource"];
  if (
    typeof reportedSource !== "string" ||
    !PAYMENT_SOURCES.includes(reportedSource as PaymentSource)
  ) {
    return {
      ok: false,
      issue: invalidField(childPath(path, "reportedSource")),
    };
  }
  const observedAt = value["observedAt"];
  if (
    typeof observedAt !== "string" ||
    parseStrictUtcTimestamp(observedAt) === undefined
  ) {
    return {
      ok: false,
      issue: cliIssue("AS_OF_INVALID", childPath(path, "observedAt")),
    };
  }
  const sourceRef = value["sourceRef"];
  const sourcePath = childPath(path, "sourceRef");
  if (!isRecord(sourceRef)) {
    return { ok: false, issue: invalidField(sourcePath) };
  }
  const unknownSource = checkAllowedKeys(
    sourceRef,
    PAYMENT_SOURCE_REF_KEYS,
    sourcePath,
  );
  if (unknownSource !== undefined) {
    return { ok: false, issue: unknownSource };
  }
  const missingSource = checkRequiredKeys(
    sourceRef,
    PAYMENT_SOURCE_REF_KEYS,
    sourcePath,
  );
  if (missingSource !== undefined) {
    return { ok: false, issue: missingSource };
  }
  const sourceId = sourceRef["sourceId"];
  if (
    typeof sourceId !== "string" ||
    sourceId.length > 128 ||
    !IDENTIFIER_PATTERN.test(sourceId)
  ) {
    return {
      ok: false,
      issue: invalidField(childPath(sourcePath, "sourceId"), 128),
    };
  }
  const evidencePath = sourceRef["evidencePath"];
  if (
    typeof evidencePath !== "string" ||
    evidencePath.length > 256 ||
    !EVIDENCE_PATH_PATTERN.test(evidencePath)
  ) {
    return {
      ok: false,
      issue: invalidField(childPath(sourcePath, "evidencePath"), 256),
    };
  }
  return {
    ok: true,
    value: Object.freeze({
      reportedSource: reportedSource as PaymentSource,
      observedAt,
      sourceRef: Object.freeze({
        sourceId,
        evidencePath,
      }),
    }),
  };
}

function parseReviewOptions(
  value: unknown,
  expectedTargetVersion: string,
):
  | { readonly ok: true; readonly value: ReviewOptions }
  | { readonly ok: false; readonly issue: CliIssue } {
  if (!isRecord(value)) {
    return { ok: false, issue: invalidField("/reviewOptions") };
  }
  const unknown = checkAllowedKeys(
    value,
    REVIEW_OPTIONS_KEYS,
    "/reviewOptions",
  );
  if (unknown !== undefined) {
    return { ok: false, issue: unknown };
  }
  const options: {
    capabilityEvidence?: readonly CapabilityEvidence[];
    paymentSourceEvidence?: readonly PaymentSourceEvidence[];
  } = {};
  const rawCapability = value["capabilityEvidence"];
  if (rawCapability !== undefined) {
    if (!Array.isArray(rawCapability)) {
      return {
        ok: false,
        issue: invalidField("/reviewOptions/capabilityEvidence"),
      };
    }
    if (rawCapability.length > CLI_MAX_OPTION_ENTRIES) {
      return {
        ok: false,
        issue: cliIssue(
          "MAX_RECORDS_EXCEEDED",
          "/reviewOptions/capabilityEvidence",
          { limit: CLI_MAX_OPTION_ENTRIES },
        ),
      };
    }
    const entries: CapabilityEvidence[] = [];
    for (let index = 0; index < rawCapability.length; index += 1) {
      const parsed = parseCapabilityEvidence(
        rawCapability[index],
        index,
        expectedTargetVersion,
      );
      if (!parsed.ok) return { ok: false, issue: parsed.issue };
      entries.push(parsed.value);
    }
    options.capabilityEvidence = Object.freeze(entries);
  }
  const rawPayment = value["paymentSourceEvidence"];
  if (rawPayment !== undefined) {
    if (!Array.isArray(rawPayment)) {
      return {
        ok: false,
        issue: invalidField("/reviewOptions/paymentSourceEvidence"),
      };
    }
    if (rawPayment.length > CLI_MAX_OPTION_ENTRIES) {
      return {
        ok: false,
        issue: cliIssue(
          "MAX_RECORDS_EXCEEDED",
          "/reviewOptions/paymentSourceEvidence",
          { limit: CLI_MAX_OPTION_ENTRIES },
        ),
      };
    }
    const entries: PaymentSourceEvidence[] = [];
    for (let index = 0; index < rawPayment.length; index += 1) {
      const parsed = parsePaymentSourceEvidence(rawPayment[index], index);
      if (!parsed.ok) return { ok: false, issue: parsed.issue };
      entries.push(parsed.value);
    }
    options.paymentSourceEvidence = Object.freeze(entries);
  }
  return { ok: true, value: Object.freeze(options) };
}

export function parseReviewRequest(
  input: string | Uint8Array,
  schema: SchemaBundle,
): CliRequestResult<ReviewCliRequest> {
  const parsed = parseJsonRecord(input);
  if (!parsed.ok) return fail(parsed.issues);
  const value = parsed.value;
  const topIssue =
    checkAllowedKeys(value, REVIEW_KEYS, "/") ??
    checkRequiredKeys(value, REVIEW_REQUIRED_KEYS, "/");
  if (topIssue !== undefined) return fail([topIssue]);

  if (value["inputVersion"] !== REVIEW_INPUT_VERSION) {
    return fail([
      cliIssue("DOCUMENT_VERSION_UNSUPPORTED", "/inputVersion"),
    ]);
  }
  const asOf = value["asOf"];
  const asOfMs = parseStrictUtcTimestamp(asOf);
  if (typeof asOf !== "string" || asOfMs === undefined) {
    return fail([cliIssue("AS_OF_INVALID", "/asOf")]);
  }
  const expectedTargetVersion = value["expectedTargetVersion"];
  if (!validTargetVersion(expectedTargetVersion)) {
    return fail([
      cliIssue("TARGET_VERSION_UNSUPPORTED", "/expectedTargetVersion"),
    ]);
  }
  const dataOrigin = value["dataOrigin"];
  if (
    typeof dataOrigin !== "string" ||
    !DATA_ORIGINS.includes(dataOrigin as ReviewDataOrigin)
  ) {
    return fail([invalidField("/dataOrigin")]);
  }

  const policyResult = validateDocument(
    value["policy"],
    { kind: "policy", schemaVersion: "kasp.policy.v1" },
    schema,
    "/policy",
  );
  if (!policyResult.ok) return fail([policyResult.issue]);
  const draftResult = validateDocument(
    value["draft"],
    { kind: "draft", schemaVersion: "kasp.draft.v1" },
    schema,
    "/draft",
  );
  if (!draftResult.ok) return fail([draftResult.issue]);

  const policyTargetIssue = checkTargetVersion(
    policyResult.record,
    expectedTargetVersion,
    "/policy",
  );
  if (policyTargetIssue !== undefined) return fail([policyTargetIssue]);
  const draftTargetIssue = checkTargetVersion(
    draftResult.record,
    expectedTargetVersion,
    "/draft",
  );
  if (draftTargetIssue !== undefined) return fail([draftTargetIssue]);

  const draftVersionIssue = checkDraftAdapterVersions(
    draftResult.record,
    "/draft",
  );
  if (draftVersionIssue !== undefined) return fail([draftVersionIssue]);

  const policyOrigin = checkDataOrigin(
    policyResult.record,
    dataOrigin as ReviewDataOrigin,
    "/policy",
  );
  if (policyOrigin !== undefined) return fail([policyOrigin]);
  const draftOrigin = checkDataOrigin(
    draftResult.record,
    dataOrigin as ReviewDataOrigin,
    "/draft",
  );
  if (draftOrigin !== undefined) return fail([draftOrigin]);

  const policyTime = assessPolicyTimeAndTrust(policyResult.record, asOfMs);
  if (!policyTime.ok) return fail([policyTime.issue]);
  const reviewLimitations: string[] = [
    ...policyTime.assessment.limitations,
  ];

  let reviewOptions: ReviewOptions = {};
  if (value["reviewOptions"] !== undefined) {
    const optionsResult = parseReviewOptions(
      value["reviewOptions"],
      expectedTargetVersion,
    );
    if (!optionsResult.ok) return fail([optionsResult.issue]);
    reviewOptions = optionsResult.value;
  }
  if (reviewOptions.paymentSourceEvidence !== undefined) {
    const kept: PaymentSourceEvidence[] = [];
    let excludedFuture = false;
    for (const entry of reviewOptions.paymentSourceEvidence) {
      const observedAtMs = parseStrictUtcTimestamp(entry.observedAt);
      if (observedAtMs === undefined) {
        return fail([cliIssue("AS_OF_INVALID", "/reviewOptions/paymentSourceEvidence")]);
      }
      if (observedAtMs > asOfMs) {
        excludedFuture = true;
      } else {
        kept.push(entry);
      }
    }
    if (excludedFuture) {
      reviewLimitations.push(PAYMENT_EVIDENCE_FUTURE_LIMITATION);
      reviewOptions = Object.freeze({
        ...reviewOptions,
        paymentSourceEvidence: Object.freeze(kept),
      });
    }
  }

  const request: ReviewCliRequest = Object.freeze({
    inputVersion: REVIEW_INPUT_VERSION,
    asOf,
    expectedTargetVersion,
    dataOrigin: dataOrigin as ReviewDataOrigin,
    policy: toPolicyInput(
      policyResult.record,
      expectedTargetVersion,
      policyTime.assessment.trustStatus,
    ),
    draft: toDraftInput(draftResult.record, expectedTargetVersion),
    reviewOptions,
    reviewLimitations: Object.freeze([...reviewLimitations]),
  });
  return Object.freeze({ status: "ok", request });
}

function validateScopeKeys(scope: unknown): CliIssue | undefined {
  if (!isRecord(scope)) {
    return cliIssue("CLI_SCOPE_INVALID", "/scope");
  }
  const unknown = checkAllowedKeys(scope, SCOPE_KEYS, "/scope");
  if (unknown !== undefined) return unknown;

  const rawBindings = scope["assetBindings"];
  if (rawBindings !== undefined) {
    if (!Array.isArray(rawBindings)) {
      return cliIssue("CLI_SCOPE_INVALID", "/scope/assetBindings");
    }
    for (let index = 0; index < rawBindings.length; index += 1) {
      const binding = rawBindings[index];
      const path = `/scope/assetBindings/${index}`;
      if (!isRecord(binding)) {
        return cliIssue("CLI_SCOPE_INVALID", path);
      }
      const unknownBinding = checkAllowedKeys(
        binding,
        ASSET_BINDING_KEYS,
        path,
      );
      if (unknownBinding !== undefined) return unknownBinding;
    }
  }

  const rawWindow = scope["timeWindow"];
  if (rawWindow !== undefined) {
    if (!isRecord(rawWindow)) {
      return cliIssue("CLI_SCOPE_INVALID", "/scope/timeWindow");
    }
    const unknownWindow = checkAllowedKeys(
      rawWindow,
      TIME_WINDOW_KEYS,
      "/scope/timeWindow",
    );
    if (unknownWindow !== undefined) return unknownWindow;
  }
  return undefined;
}

export function parseReconcileRequest(
  input: string | Uint8Array,
  _schema: SchemaBundle,
): CliRequestResult<ReconcileCliRequest> {
  const parsed = parseJsonRecord(input);
  if (!parsed.ok) return fail(parsed.issues);
  const value = parsed.value;
  const topIssue =
    checkAllowedKeys(value, RECONCILE_KEYS, "/") ??
    checkRequiredKeys(value, RECONCILE_REQUIRED_KEYS, "/");
  if (topIssue !== undefined) return fail([topIssue]);

  if (value["inputVersion"] !== RECONCILE_INPUT_VERSION) {
    return fail([
      cliIssue("DOCUMENT_VERSION_UNSUPPORTED", "/inputVersion"),
    ]);
  }
  const asOf = value["asOf"];
  if (typeof asOf !== "string" || parseStrictUtcTimestamp(asOf) === undefined) {
    return fail([cliIssue("AS_OF_INVALID", "/asOf")]);
  }
  const expectedTargetVersion = value["expectedTargetVersion"];
  if (!validTargetVersion(expectedTargetVersion)) {
    return fail([
      cliIssue("TARGET_VERSION_UNSUPPORTED", "/expectedTargetVersion"),
    ]);
  }
  const activityPages = value["activityPages"];
  if (!Array.isArray(activityPages)) {
    return fail([invalidField("/activityPages")]);
  }
  if (value["scope"] !== undefined) {
    const scopeIssue = validateScopeKeys(value["scope"]);
    if (scopeIssue !== undefined) return fail([scopeIssue]);
  }
  if (value["draft"] !== undefined && isRecord(value["draft"])) {
    const draftVersionIssue = checkDraftAdapterVersions(
      value["draft"],
      "/draft",
    );
    if (draftVersionIssue !== undefined) return fail([draftVersionIssue]);
  }

  const request: ReconcileCliRequest = Object.freeze({
    inputVersion: RECONCILE_INPUT_VERSION,
    asOf,
    expectedTargetVersion,
    activityPages: Object.freeze([...activityPages]),
    ...(value["official"] === undefined ? {} : { official: value["official"] }),
    ...(value["claim"] === undefined ? {} : { claim: value["claim"] }),
    ...(value["draft"] === undefined ? {} : { draft: value["draft"] }),
    ...(value["policy"] === undefined ? {} : { policy: value["policy"] }),
    ...(value["scope"] === undefined
      ? {}
      : { scope: value["scope"] as ReconcileScopeEvidence }),
  });
  return Object.freeze({ status: "ok", request });
}
