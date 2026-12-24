import {
  assertBudgetLimits,
  assertCurrency,
  compareDecimals,
  MoneyError,
  parseDecimal,
} from "../money.js";
import type {
  BaselineDecision,
  BaselineDecisionStatus,
  BaselineDocumentDataOrigin,
  BaselineEvaluationInput,
  BaselineExitCode,
  BaselineObservedDocuments,
  BaselineReason,
  BaselineReasonCode,
  BaselineReasonSeverity,
  BaselineSelection,
  BaselineTermsSnapshot,
  BaselineType,
} from "./types.js";
import {
  BASELINE_EXIT_CODE_NAMES,
  BASELINE_EXIT_CODES,
  BASELINE_RULE_SET_VERSION,
} from "./types.js";
import { parseStrictUtcTimestamp } from "./time.js";

const MAX_TERMS_LENGTH = 80;
const MAX_TTL_SECONDS = 31536000;
const TARGET_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/u;
const DATA_ORIGINS: readonly BaselineDocumentDataOrigin[] = Object.freeze([
  "synthetic",
  "public_source",
  "user_provided_redacted",
  "derived",
  "unknown",
]);

interface FixedMessage {
  readonly severity: BaselineReasonSeverity;
  readonly message: string;
}

const MESSAGES: Readonly<Record<BaselineReasonCode, FixedMessage>> = Object.freeze({
  BASELINE_INPUT_INVALID: {
    severity: "error",
    message: "Baseline input is not a supported object.",
  },
  BASELINE_TARGET_MISSING: {
    severity: "error",
    message: "An explicit expected target version is required.",
  },
  BASELINE_FIELDS_MISSING: {
    severity: "error",
    message: "A baseline document is missing required fields.",
  },
  BASELINE_DOCUMENT_UNSUPPORTED: {
    severity: "error",
    message: "Baseline document version or structure is not supported.",
  },
  BASELINE_TARGET_MISMATCH: {
    severity: "error",
    message: "Baseline target version does not match the expected target.",
  },
  BASELINE_SOURCE_CONFLICT: {
    severity: "error",
    message: "Baseline sources conflict and cannot both define the baseline.",
  },
  BASELINE_TIME_INVALID: {
    severity: "error",
    message: "A baseline timestamp is missing or invalid.",
  },
  BASELINE_TIME_ORDER_INVALID: {
    severity: "error",
    message: "Baseline timestamps are out of order.",
  },
  BASELINE_TIME_FUTURE: {
    severity: "error",
    message: "A baseline timestamp is later than the explicit analysis time.",
  },
  BASELINE_EXPIRED: {
    severity: "warning",
    message:
      "The official record derived TTL ended before or at the explicit analysis time.",
  },
  BASELINE_TERMS_INVALID: {
    severity: "error",
    message: "Baseline terms fail exact money, TTL, or payment-source checks.",
  },
  BASELINE_PAYMENT_SOURCE_UNKNOWN: {
    severity: "warning",
    message: "The baseline payment source is undetermined; source checks remain open.",
  },
  BASELINE_MISSING: {
    severity: "warning",
    message: "No official post-approval record or user claim was provided.",
  },
  BASELINE_DRAFT_EXCLUDED: {
    severity: "warning",
    message: "An unapproved draft is never a baseline, regardless of its labels.",
  },
  BASELINE_DRAFT_AS_BASELINE: {
    severity: "error",
    message:
      "An unapproved draft cannot be an approval baseline even when it claims eligibility.",
  },
  BASELINE_CLAIM_TIME_CONFLICT: {
    severity: "error",
    message:
      "Claim transcription time precedes the official approval time; corroboration is not allowed.",
  },
  BASELINE_CLAIM_ORIGIN_CONFLICT: {
    severity: "error",
    message:
      "Synthetic and non-synthetic sources cannot corroborate each other.",
  },
  OFFICIAL_RECORD_ACCEPTED: {
    severity: "info",
    message:
      "Official post-approval record selected as the baseline; authenticity and authorization were not verified.",
  },
  CLAIM_ACCEPTED_NOT_OFFICIAL: {
    severity: "info",
    message:
      "User-transcribed claim selected only for claim checking; it is not an official approval baseline.",
  },
  CLAIM_CORROBORATES_OFFICIAL: {
    severity: "info",
    message:
      "Claim terms, time order, and provenance class are compatible with the official record; this does not prove the same approval.",
  },
});

const LIMITATIONS = Object.freeze([
  "A selected baseline is a user-provided record, not proof of authorization, authenticity, or runtime enforcement.",
  "KASP validates only internal structure, exact terms, target/version labels, and explicit timestamp ordering.",
  "No provider identity, signature, artifact digest, or on-chain state was verified.",
  "A user_claim can check claimed terms but cannot establish an official approval baseline.",
  "An unapproved draft is never promoted to an official baseline.",
  "Equal terms and compatible timestamps do not prove that a claim and an official record describe the same approval.",
  "No activity records were examined; D8 reconciliation is not implemented.",
]);

function reason(code: BaselineReasonCode): BaselineReason {
  const fixed = MESSAGES[code];
  return Object.freeze({
    code,
    severity: fixed.severity,
    message: fixed.message,
  });
}

function sortReasons(reasons: readonly BaselineReason[]): readonly BaselineReason[] {
  const byCode = new Map<BaselineReasonCode, BaselineReason>();
  for (const item of reasons) {
    byCode.set(item.code, item);
  }
  return Object.freeze(
    [...byCode.values()].sort((left, right) =>
      left.code < right.code ? -1 : left.code > right.code ? 1 : 0,
    ),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyObserved(): BaselineObservedDocuments {
  return Object.freeze({
    officialProvided: false,
    claimProvided: false,
    draftProvided: false,
    officialDataOrigin: null,
    claimDataOrigin: null,
    draftDataOrigin: null,
  });
}

function rawDataOrigin(value: unknown): BaselineDocumentDataOrigin | null {
  if (!isRecord(value)) {
    return null;
  }
  const origin = value["dataOrigin"];
  return typeof origin === "string" &&
    DATA_ORIGINS.includes(origin as BaselineDocumentDataOrigin)
    ? (origin as BaselineDocumentDataOrigin)
    : null;
}

function validTerms(value: unknown): BaselineTermsSnapshot | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const currency = value["currency"];
  const perCallLimit = value["perCallLimit"];
  const totalLimit = value["totalLimit"];
  const ttlSeconds = value["ttlSeconds"];
  const paymentSource = value["paymentSource"];
  if (
    typeof currency !== "string" ||
    typeof perCallLimit !== "string" ||
    typeof totalLimit !== "string" ||
    typeof ttlSeconds !== "number" ||
    typeof paymentSource !== "string"
  ) {
    return undefined;
  }
  if (
    currency.length > 12 ||
    perCallLimit.length > MAX_TERMS_LENGTH ||
    totalLimit.length > MAX_TERMS_LENGTH ||
    !Number.isSafeInteger(ttlSeconds) ||
    ttlSeconds < 1 ||
    ttlSeconds > MAX_TTL_SECONDS ||
    !["allowance", "separate_session", "other", "undetermined"].includes(
      paymentSource,
    )
  ) {
    return undefined;
  }
  try {
    assertCurrency(currency);
    parseDecimal(perCallLimit);
    parseDecimal(totalLimit);
    assertBudgetLimits({ currency, perCallLimit, totalLimit });
  } catch (error) {
    if (error instanceof MoneyError) {
      return undefined;
    }
    throw error;
  }
  return Object.freeze({
    currency,
    perCallLimit,
    totalLimit,
    ttlSeconds,
    paymentSource: paymentSource as BaselineTermsSnapshot["paymentSource"],
  });
}

function sameTerms(
  left: BaselineTermsSnapshot,
  right: BaselineTermsSnapshot,
): boolean {
  if (
    left.currency !== right.currency ||
    left.paymentSource !== right.paymentSource ||
    left.ttlSeconds !== right.ttlSeconds
  ) {
    return false;
  }
  try {
    return (
      compareDecimals(
        left.perCallLimit,
        right.perCallLimit,
        left.currency,
        right.currency,
      ) === 0 &&
      compareDecimals(
        left.totalLimit,
        right.totalLimit,
        left.currency,
        right.currency,
      ) === 0
    );
  } catch (error) {
    if (error instanceof MoneyError) {
      return false;
    }
    throw error;
  }
}

function makeDecision(
  asOf: string | null,
  status: BaselineDecisionStatus,
  baselineType: BaselineType,
  observed: BaselineObservedDocuments,
  reasons: readonly BaselineReason[],
  dataOrigin: BaselineDocumentDataOrigin,
  selected: BaselineSelection | null,
): BaselineDecision {
  const exitCode: BaselineExitCode = BASELINE_EXIT_CODES[status];
  const effectiveBaselineType: BaselineType =
    selected === null ? "none" : baselineType;
  return Object.freeze({
    ruleSetVersion: BASELINE_RULE_SET_VERSION,
    asOf,
    status,
    baselineType: effectiveBaselineType,
    exitCode,
    exitCodeName: BASELINE_EXIT_CODE_NAMES[exitCode],
    dataOrigin,
    selected,
    observed,
    reasons: sortReasons(reasons),
    limitations: LIMITATIONS,
    authenticityVerified: false as const,
    authorizationProven: false as const,
    officialComplianceAssessed: false as const,
    reviewIsApproval: false as const,
    authorizesPayment: false as const,
    generatesShellCommands: false as const,
    activityComparison: "not_performed" as const,
  });
}

interface ParsedDocument {
  readonly document: Record<string, unknown>;
  readonly baselineType: "official_post_approval" | "user_claim";
  readonly terms: BaselineTermsSnapshot;
  readonly targetVersion: string;
}

function parseDocument(
  value: unknown,
  expected: "official_post_approval" | "user_claim",
  input: BaselineEvaluationInput,
): { readonly ok: true; readonly document: ParsedDocument } | {
  readonly ok: false;
  readonly reason: BaselineReasonCode;
} {
  if (!isRecord(value)) {
    return { ok: false, reason: "BASELINE_INPUT_INVALID" };
  }
  if (
    value["kind"] !== "approval_baseline" ||
    value["schemaVersion"] !== "kasp.approval.v1"
  ) {
    return { ok: false, reason: "BASELINE_DOCUMENT_UNSUPPORTED" };
  }
  const validation = input.schema.validate(value);
  if (!validation.valid) {
    return {
      ok: false,
      reason: validation.issues.some((issue) => issue.keyword === "required")
        ? "BASELINE_FIELDS_MISSING"
        : "BASELINE_DOCUMENT_UNSUPPORTED",
    };
  }
  if (value["baselineType"] !== expected) {
    return { ok: false, reason: "BASELINE_DOCUMENT_UNSUPPORTED" };
  }
  const targetVersion = value["targetVersion"];
  if (
    typeof targetVersion !== "string" ||
    targetVersion !== input.expectedTargetVersion
  ) {
    return { ok: false, reason: "BASELINE_TARGET_MISMATCH" };
  }
  const terms = validTerms(value["terms"]);
  if (terms === undefined) {
    return { ok: false, reason: "BASELINE_TERMS_INVALID" };
  }
  if (expected === "official_post_approval") {
    const source = value["source"];
    if (
      !isRecord(source) ||
      typeof source["sourceId"] !== "string" ||
      typeof source["artifactSha256"] !== "string"
    ) {
      return { ok: false, reason: "BASELINE_DOCUMENT_UNSUPPORTED" };
    }
  }
  return {
    ok: true,
    document: Object.freeze({
      document: value,
      baselineType: expected,
      terms,
      targetVersion,
    }),
  };
}

interface OfficialTimeSuccess {
  readonly ok: true;
  readonly approvedAt: string;
  readonly retrievedAt: string;
  readonly expiresAt: string;
  readonly approvedAtMs: number;
  readonly reasons: readonly BaselineReason[];
}

type OfficialTimeCheck =
  | OfficialTimeSuccess
  | {
      readonly ok: false;
      readonly status: "unsupported_input" | "indeterminate";
      readonly reasons: readonly BaselineReason[];
    };

interface ClaimTimeSuccess {
  readonly ok: true;
  readonly transcribedAt: string;
  readonly transcribedAtMs: number;
  readonly reasons: readonly BaselineReason[];
}

type ClaimTimeCheck =
  | ClaimTimeSuccess
  | {
      readonly ok: false;
      readonly status: "unsupported_input" | "indeterminate";
      readonly reasons: readonly BaselineReason[];
    };

function validateOfficialTimes(
  official: ParsedDocument,
  asOfMs: number,
): OfficialTimeCheck {
  const document = official.document;
  const approvedAtMs = parseStrictUtcTimestamp(document["approvedAt"]);
  const source = document["source"];
  const retrievedAtMs = isRecord(source)
    ? parseStrictUtcTimestamp(source["retrievedAt"])
    : undefined;
  if (approvedAtMs === undefined || retrievedAtMs === undefined) {
    return {
      ok: false,
      status: "unsupported_input",
      reasons: [reason("BASELINE_TIME_INVALID")],
    };
  }
  if (approvedAtMs > asOfMs || retrievedAtMs > asOfMs) {
    return {
      ok: false,
      status: "indeterminate",
      reasons: [reason("BASELINE_TIME_FUTURE")],
    };
  }
  if (retrievedAtMs < approvedAtMs) {
    return {
      ok: false,
      status: "unsupported_input",
      reasons: [reason("BASELINE_TIME_ORDER_INVALID")],
    };
  }
  const expiresAtMs = approvedAtMs + official.terms.ttlSeconds * 1000;
  if (!Number.isFinite(expiresAtMs)) {
    return {
      ok: false,
      status: "unsupported_input",
      reasons: [reason("BASELINE_TIME_INVALID")],
    };
  }
  const reasons: BaselineReason[] = [];
  if (asOfMs >= expiresAtMs) {
    reasons.push(reason("BASELINE_EXPIRED"));
  }
  return {
    ok: true,
    approvedAt: new Date(approvedAtMs).toISOString(),
    retrievedAt: new Date(retrievedAtMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    approvedAtMs,
    reasons,
  };
}

function validateClaimTime(
  claim: ParsedDocument,
  asOfMs: number,
): ClaimTimeCheck {
  const transcribedAtMs = parseStrictUtcTimestamp(
    claim.document["transcribedAt"],
  );
  if (transcribedAtMs === undefined) {
    return {
      ok: false,
      status: "unsupported_input",
      reasons: [reason("BASELINE_TIME_INVALID")],
    };
  }
  if (transcribedAtMs > asOfMs) {
    return {
      ok: false,
      status: "indeterminate",
      reasons: [reason("BASELINE_TIME_FUTURE")],
    };
  }
  return {
    ok: true,
    transcribedAt: new Date(transcribedAtMs).toISOString(),
    transcribedAtMs,
    reasons: [],
  };
}

type DraftClassification = "none" | "excluded" | "as_baseline";

function classifyDraft(value: unknown): DraftClassification {
  if (!isRecord(value)) {
    return "none";
  }
  const draftLike =
    value["kind"] === "draft" ||
    value["schemaVersion"] === "kasp.draft.v1" ||
    value["sourceType"] === "unapproved_draft";
  if (!draftLike && value["baselineEligible"] !== true) {
    return "none";
  }
  return value["baselineEligible"] === true || value["baselineType"] === "official_post_approval"
    ? "as_baseline"
    : "excluded";
}

function validateDraft(
  value: unknown,
  input: BaselineEvaluationInput,
): { readonly ok: true } | { readonly ok: false; readonly reason: BaselineReasonCode } {
  const classification = classifyDraft(value);
  if (classification === "as_baseline") {
    return { ok: false, reason: "BASELINE_DRAFT_AS_BASELINE" };
  }
  const validation = input.schema.validate(value);
  if (!validation.valid) {
    return {
      ok: false,
      reason: validation.issues.some((issue) => issue.keyword === "required")
        ? "BASELINE_FIELDS_MISSING"
        : "BASELINE_DOCUMENT_UNSUPPORTED",
    };
  }
  if (
    !isRecord(value) ||
    value["kind"] !== "draft" ||
    value["schemaVersion"] !== "kasp.draft.v1" ||
    value["sourceType"] !== "unapproved_draft" ||
    value["baselineEligible"] !== false
  ) {
    return { ok: false, reason: "BASELINE_DOCUMENT_UNSUPPORTED" };
  }
  const targetVersion = value["targetVersion"];
  if (
    typeof targetVersion !== "string" ||
    targetVersion !== input.expectedTargetVersion
  ) {
    return { ok: false, reason: "BASELINE_TARGET_MISMATCH" };
  }
  if (validTerms(value["proposedTerms"]) === undefined) {
    return { ok: false, reason: "BASELINE_TERMS_INVALID" };
  }
  return { ok: true };
}

/**
 * Deterministically selects an approval baseline or a claim-only comparison
 * target. Pure function: no I/O, clock, network, shell, or environment access.
 */
export function selectApprovalBaseline(
  input: BaselineEvaluationInput,
): BaselineDecision {
  if (!isRecord(input) || typeof input.schema?.validate !== "function") {
    return makeDecision(
      null,
      "unsupported_input",
      "none",
      emptyObserved(),
      [reason("BASELINE_INPUT_INVALID")],
      "unknown",
      null,
    );
  }
  const asOfMs = parseStrictUtcTimestamp(input.asOf);
  if (asOfMs === undefined) {
    return makeDecision(
      null,
      "unsupported_input",
      "none",
      emptyObserved(),
      [reason("BASELINE_TIME_INVALID")],
      "unknown",
      null,
    );
  }
  const asOf = new Date(asOfMs).toISOString();
  if (
    typeof input.expectedTargetVersion !== "string" ||
    input.expectedTargetVersion.length === 0 ||
    input.expectedTargetVersion.toLowerCase() === "unknown"
  ) {
    return makeDecision(
      asOf,
      "unsupported_input",
      "none",
      emptyObserved(),
      [reason("BASELINE_TARGET_MISSING")],
      "unknown",
      null,
    );
  }
  if (!TARGET_VERSION_PATTERN.test(input.expectedTargetVersion)) {
    return makeDecision(
      asOf,
      "unsupported_input",
      "none",
      emptyObserved(),
      [reason("BASELINE_INPUT_INVALID")],
      "unknown",
      null,
    );
  }
  const observed: BaselineObservedDocuments = Object.freeze({
    officialProvided: input.official !== undefined,
    claimProvided: input.claim !== undefined,
    draftProvided: input.draft !== undefined,
    officialDataOrigin: rawDataOrigin(input.official),
    claimDataOrigin: rawDataOrigin(input.claim),
    draftDataOrigin: rawDataOrigin(input.draft),
  });

  const draftClassification =
    input.draft === undefined ? "none" : classifyDraft(input.draft);
  if (draftClassification === "as_baseline") {
    return makeDecision(
      asOf,
      "unsupported_input",
      "none",
      observed,
      [reason("BASELINE_DRAFT_AS_BASELINE")],
      "unknown",
      null,
    );
  }
  if (input.draft !== undefined) {
    const validated = validateDraft(input.draft, input);
    if (!validated.ok) {
      return makeDecision(
        asOf,
        "unsupported_input",
        "none",
        observed,
        [reason(validated.reason)],
        "unknown",
        null,
      );
    }
  }

  if (input.official !== undefined) {
    const officialClassification = classifyDraft(input.official);
    if (officialClassification === "as_baseline") {
      return makeDecision(
        asOf,
        "unsupported_input",
        "none",
        observed,
        [reason("BASELINE_DRAFT_AS_BASELINE")],
        "unknown",
        null,
      );
    }
    if (officialClassification === "excluded") {
      return makeDecision(
        asOf,
        "unsupported_input",
        "none",
        observed,
        [reason("BASELINE_DRAFT_EXCLUDED")],
        "unknown",
        null,
      );
    }
  }
  if (input.claim !== undefined) {
    const claimClassification = classifyDraft(input.claim);
    if (claimClassification === "as_baseline") {
      return makeDecision(
        asOf,
        "unsupported_input",
        "none",
        observed,
        [reason("BASELINE_DRAFT_AS_BASELINE")],
        "unknown",
        null,
      );
    }
    if (claimClassification === "excluded") {
      return makeDecision(
        asOf,
        "unsupported_input",
        "none",
        observed,
        [reason("BASELINE_DRAFT_EXCLUDED")],
        "unknown",
        null,
      );
    }
  }

  let official: ParsedDocument | undefined;
  if (input.official !== undefined) {
    const parsed = parseDocument(
      input.official,
      "official_post_approval",
      input,
    );
    if (!parsed.ok) {
      return makeDecision(
        asOf,
        "unsupported_input",
        "none",
        observed,
        [reason(parsed.reason)],
        "unknown",
        null,
      );
    }
    official = parsed.document;
  }

  let claim: ParsedDocument | undefined;
  if (input.claim !== undefined) {
    const parsed = parseDocument(input.claim, "user_claim", input);
    if (!parsed.ok) {
      return makeDecision(
        asOf,
        "unsupported_input",
        "none",
        observed,
        [reason(parsed.reason)],
        "unknown",
        null,
      );
    }
    claim = parsed.document;
  }

  const officialOrigin = rawDataOrigin(official?.document) ?? "unknown";
  const claimOrigin = rawDataOrigin(claim?.document) ?? "unknown";
  const draftReason =
    input.draft === undefined ? undefined : reason("BASELINE_DRAFT_EXCLUDED");

  if (official === undefined && claim === undefined) {
    return makeDecision(
      asOf,
      "indeterminate",
      "none",
      observed,
      [reason("BASELINE_MISSING"), ...(draftReason === undefined ? [] : [draftReason])],
      "unknown",
      null,
    );
  }

  if (official !== undefined) {
    const times = validateOfficialTimes(official, asOfMs);
    if (!times.ok) {
      return makeDecision(
        asOf,
        times.status,
        "none",
        observed,
        times.reasons,
        "unknown",
        null,
      );
    }
    let claimCorroborated = false;
    const reasons: BaselineReason[] = [
      reason("OFFICIAL_RECORD_ACCEPTED"),
      ...times.reasons,
      ...(draftReason === undefined ? [] : [draftReason]),
    ];
    if (official.terms.paymentSource === "undetermined") {
      reasons.push(reason("BASELINE_PAYMENT_SOURCE_UNKNOWN"));
    }
    if (claim !== undefined) {
      const claimTimes = validateClaimTime(claim, asOfMs);
      if (!claimTimes.ok) {
        return makeDecision(
          asOf,
          claimTimes.status,
          "none",
          observed,
          claimTimes.reasons,
          "unknown",
          null,
        );
      }
      if (!sameTerms(official.terms, claim.terms)) {
        return makeDecision(
          asOf,
          "indeterminate",
          "none",
          observed,
          [reason("BASELINE_SOURCE_CONFLICT")],
          "unknown",
          null,
        );
      }
      if (claimTimes.transcribedAtMs < times.approvedAtMs) {
        return makeDecision(
          asOf,
          "indeterminate",
          "none",
          observed,
          [reason("BASELINE_CLAIM_TIME_CONFLICT")],
          "unknown",
          null,
        );
      }
      if (
        (officialOrigin === "synthetic") !==
        (claimOrigin === "synthetic")
      ) {
        return makeDecision(
          asOf,
          "indeterminate",
          "none",
          observed,
          [reason("BASELINE_CLAIM_ORIGIN_CONFLICT")],
          "unknown",
          null,
        );
      }
      claimCorroborated = true;
      reasons.push(reason("CLAIM_CORROBORATES_OFFICIAL"));
    }
    const selection: BaselineSelection = Object.freeze({
      baselineType: "official_post_approval",
      terms: official.terms,
      targetVersion: official.targetVersion,
      sourceAlias: "official-post-approval-record",
      approvedAt: times.approvedAt,
      retrievedAt: times.retrievedAt,
      expiresAt: times.expiresAt,
      claimCorroborated,
      claimIsAuthoritative: false as const,
      authenticityVerified: false as const,
      authorizationProven: false as const,
    });
    return makeDecision(
      asOf,
      "resolved",
      "official_post_approval",
      observed,
      reasons,
      officialOrigin,
      selection,
    );
  }

  const claimDocument = claim as ParsedDocument;
  const claimTimes = validateClaimTime(claimDocument, asOfMs);
  if (!claimTimes.ok) {
    return makeDecision(
      asOf,
      claimTimes.status,
      "none",
      observed,
      claimTimes.reasons,
      "unknown",
      null,
    );
  }
  const reasons: BaselineReason[] = [
    reason("CLAIM_ACCEPTED_NOT_OFFICIAL"),
    ...(draftReason === undefined ? [] : [draftReason]),
  ];
  if (claimDocument.terms.paymentSource === "undetermined") {
    reasons.push(reason("BASELINE_PAYMENT_SOURCE_UNKNOWN"));
  }
  const selection: BaselineSelection = Object.freeze({
    baselineType: "user_claim",
    terms: claimDocument.terms,
    targetVersion: claimDocument.targetVersion,
    sourceAlias: "user-transcribed-claim",
    transcribedAt: claimTimes.transcribedAt,
    claimCorroborated: false,
    claimIsAuthoritative: false as const,
    authenticityVerified: false as const,
    authorizationProven: false as const,
  });
  return makeDecision(
    asOf,
    "resolved",
    "user_claim",
    observed,
    reasons,
    claimOrigin,
    selection,
  );
}

export function baselineExitCode(decision: BaselineDecision): BaselineExitCode {
  return decision.exitCode;
}

export function compareBaselineTerms(
  left: BaselineTermsSnapshot,
  right: BaselineTermsSnapshot,
): boolean {
  return sameTerms(left, right);
}
