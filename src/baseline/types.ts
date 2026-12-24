import type { SchemaBundle } from "../schema.js";
import type { PaymentSource } from "../rules/types.js";

/**
 * Baseline selection is a separate layer from review and reconciliation.
 * A selected record is a user-provided document, not a verified authorization.
 */
export type BaselineType = "official_post_approval" | "user_claim" | "none";

export type BaselineDecisionStatus =
  | "resolved"
  | "indeterminate"
  | "unsupported_input";

export const BASELINE_RULE_SET_VERSION = "kasp.baseline-rules/1";

export const BASELINE_EXIT_CODES = Object.freeze({
  resolved: 0,
  unsupported_input: 2,
  indeterminate: 3,
} as const);

/** Code 1 is reserved for a future discrepancy conclusion; D7 never emits it. */
export const BASELINE_RESERVED_EXIT_CODES = Object.freeze({
  discrepancy_detected: 1,
} as const);

export const BASELINE_EXIT_CODE_NAMES = Object.freeze({
  0: "resolved",
  1: "discrepancy_detected",
  2: "unsupported_input",
  3: "indeterminate",
} as const);

export type BaselineExitCode = 0 | 2 | 3;

export type BaselineReasonCode =
  | "BASELINE_INPUT_INVALID"
  | "BASELINE_TARGET_MISSING"
  | "BASELINE_FIELDS_MISSING"
  | "BASELINE_DOCUMENT_UNSUPPORTED"
  | "BASELINE_TARGET_MISMATCH"
  | "BASELINE_SOURCE_CONFLICT"
  | "BASELINE_TIME_INVALID"
  | "BASELINE_TIME_ORDER_INVALID"
  | "BASELINE_TIME_FUTURE"
  | "BASELINE_EXPIRED"
  | "BASELINE_TERMS_INVALID"
  | "BASELINE_PAYMENT_SOURCE_UNKNOWN"
  | "BASELINE_MISSING"
  | "BASELINE_DRAFT_EXCLUDED"
  | "BASELINE_DRAFT_AS_BASELINE"
  | "BASELINE_CLAIM_TIME_CONFLICT"
  | "BASELINE_CLAIM_ORIGIN_CONFLICT"
  | "OFFICIAL_RECORD_ACCEPTED"
  | "CLAIM_ACCEPTED_NOT_OFFICIAL"
  | "CLAIM_CORROBORATES_OFFICIAL";

export type BaselineReasonSeverity = "info" | "warning" | "error";

export interface BaselineReason {
  readonly code: BaselineReasonCode;
  readonly severity: BaselineReasonSeverity;
  readonly message: string;
}

export interface BaselineTermsSnapshot {
  readonly currency: string;
  readonly perCallLimit: string;
  readonly totalLimit: string;
  readonly ttlSeconds: number;
  readonly paymentSource: PaymentSource;
}

export interface BaselineSelection {
  readonly baselineType: Exclude<BaselineType, "none">;
  readonly terms: BaselineTermsSnapshot;
  readonly targetVersion: string;
  readonly sourceAlias:
    | "official-post-approval-record"
    | "user-transcribed-claim";
  readonly approvedAt?: string;
  readonly retrievedAt?: string;
  readonly transcribedAt?: string;
  /** Derived from approvedAt plus ttlSeconds for official records only. */
  readonly expiresAt?: string;
  readonly claimCorroborated: boolean;
  readonly claimIsAuthoritative: false;
  readonly authenticityVerified: false;
  readonly authorizationProven: false;
}

export type BaselineDocumentDataOrigin =
  | "synthetic"
  | "public_source"
  | "user_provided_redacted"
  | "derived"
  | "unknown";

export interface BaselineObservedDocuments {
  readonly officialProvided: boolean;
  readonly claimProvided: boolean;
  readonly draftProvided: boolean;
  readonly officialDataOrigin: BaselineDocumentDataOrigin | null;
  readonly claimDataOrigin: BaselineDocumentDataOrigin | null;
  readonly draftDataOrigin: BaselineDocumentDataOrigin | null;
}

export interface BaselineDecision {
  readonly ruleSetVersion: typeof BASELINE_RULE_SET_VERSION;
  readonly asOf: string | null;
  readonly status: BaselineDecisionStatus;
  readonly baselineType: BaselineType;
  readonly exitCode: BaselineExitCode;
  readonly exitCodeName: (typeof BASELINE_EXIT_CODE_NAMES)[BaselineExitCode];
  readonly dataOrigin: BaselineDocumentDataOrigin;
  readonly selected: BaselineSelection | null;
  readonly observed: BaselineObservedDocuments;
  readonly reasons: readonly BaselineReason[];
  readonly limitations: readonly string[];
  readonly authenticityVerified: false;
  readonly authorizationProven: false;
  readonly officialComplianceAssessed: false;
  readonly reviewIsApproval: false;
  readonly authorizesPayment: false;
  readonly generatesShellCommands: false;
  readonly activityComparison: "not_performed";
}

export interface BaselineEvaluationInput {
  /** Explicit UTC analysis time; the API never reads the clock. */
  readonly asOf: string;
  /** Exact target CLI/Skills version the baseline must match. */
  readonly expectedTargetVersion: string;
  readonly official?: unknown;
  readonly claim?: unknown;
  readonly draft?: unknown;
  readonly schema: Pick<SchemaBundle, "validate">;
}
