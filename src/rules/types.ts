export type Severity = "info" | "warning" | "error";

export type ConstraintClass =
  | "enforced"
  | "recorded_only"
  | "local_only"
  | "unknown_for_version";

export type PaymentSource =
  | "allowance"
  | "separate_session"
  | "other"
  | "undetermined";

export type DisallowedPaymentSource = Exclude<PaymentSource, "undetermined">;

export type PolicyTrustStatus =
  | "trusted_copy_present"
  | "unverified"
  | "unknown";

export type MappingStatus = "verified" | "assumed" | "unknown";

export interface EvidenceSource {
  readonly sourceId: string;
  readonly evidencePath: string;
}

export interface ReviewFinding {
  readonly ruleId: RuleId;
  readonly severity: Severity;
  readonly constraintClass: ConstraintClass;
  readonly expectedSource: EvidenceSource;
  readonly actualSource: EvidenceSource;
  readonly message: string;
}

export interface PolicyInput {
  readonly policyId: string;
  readonly targetVersion: string;
  readonly trustStatus: PolicyTrustStatus;
  readonly budgetLimits: {
    readonly currency: string;
    readonly perCallLimit: string;
    readonly totalLimit: string;
  };
  readonly ttlLimitSeconds: number;
  readonly paymentSourcePolicy: {
    readonly preferred: PaymentSource;
    readonly disallowed: readonly DisallowedPaymentSource[];
  };
}

export interface ProposedTerms {
  readonly currency: string;
  readonly perCallLimit: string;
  readonly totalLimit: string;
  readonly ttlSeconds: number;
  readonly paymentSource: PaymentSource;
}

export interface DraftInput {
  readonly sourceType: "unapproved_draft";
  readonly baselineEligible: false;
  readonly targetVersion: string;
  readonly adapter: {
    readonly adapterVersion: string;
    readonly sourceDocumentVersion: string;
    readonly mappingStatus: MappingStatus;
  };
  readonly proposedTerms: ProposedTerms;
}

export type ReviewOutcome =
  | "completed"
  | "completed_with_unverified_policy"
  | "indeterminate"
  | "unsupported_input";

export type BudgetComparison =
  | "within_declared_limits"
  | "discrepancy_detected"
  | "not_comparable"
  | "not_evaluated"
  | "indeterminate";

export interface ReviewDraft {
  readonly policyId: string;
  readonly targetVersion: string;
  readonly policyTrustStatus: PolicyTrustStatus;
  readonly budgetComparison: BudgetComparison;
  readonly ttlComparison: TtlComparison;
  readonly overallStatus: OverallStatus;
  readonly coverage: ReviewCoverage;
  readonly outcome: ReviewOutcome;
  readonly findings: readonly ReviewFinding[];
  readonly limitations: readonly string[];
}

export type TtlComparison = "within_declared_limit" | "exceeded" | "indeterminate";

export type OverallStatus =
  | "no_local_conflict_in_covered_fields"
  | "local_conflict_detected"
  | "indeterminate";

export interface ReviewCoverage {
  readonly compared: readonly string[];
  readonly notModeled: readonly string[];
}

export const RULE_IDS = Object.freeze({
  policyTargetMismatch: "KASP-POLICY-001",
  policyUnverified: "KASP-POLICY-002",
  currencyMismatch: "KASP-BUDGET-001",
  perCallExceeded: "KASP-BUDGET-002",
  totalExceeded: "KASP-BUDGET-003",
  budgetNotComparable: "KASP-BUDGET-004",
  perCallBelowPolicy: "KASP-BUDGET-005",
  totalBelowPolicy: "KASP-BUDGET-006",
  perCallEqual: "KASP-BUDGET-007",
  totalEqual: "KASP-BUDGET-008",
  ttlExceeded: "KASP-TTL-001",
  ttlNotComparable: "KASP-TTL-002",
  paymentSourceDisallowed: "KASP-SOURCE-001",
  paymentSourceNotPreferred: "KASP-SOURCE-002",
  paymentSourceUndetermined: "KASP-SOURCE-003",
  draftMappingAssumed: "KASP-DRAFT-001",
  draftMappingUnknown: "KASP-DRAFT-002",
} as const);

export type RuleId = (typeof RULE_IDS)[keyof typeof RULE_IDS];

const RULE_ID_VALUES = Object.freeze(Object.values(RULE_IDS));
if (new Set(RULE_ID_VALUES).size !== RULE_ID_VALUES.length) {
  throw new Error("KASP rule identifiers must be unique");
}
