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

export type ConcretePaymentSource = Exclude<PaymentSource, "undetermined">;

export type DisallowedPaymentSource = ConcretePaymentSource;

export type PolicyTrustStatus =
  | "trusted_copy_present"
  | "unverified"
  | "unknown";

export type MappingStatus = "verified" | "assumed" | "unknown";

export interface EvidenceSource {
  readonly sourceId: string;
  readonly evidencePath: string;
}

export const CAPABILITY_CONSTRAINT_IDS = Object.freeze([
  "assetAllowlist",
  "budget.perCallLimit",
  "budget.totalLimit",
  "endpointScope",
  "paymentSource",
  "protocolField",
  "routingCost",
  "taskSummary",
  "ttl.seconds",
] as const);

export type CapabilityConstraintId =
  (typeof CAPABILITY_CONSTRAINT_IDS)[number];

export interface CapabilitySourceRef {
  readonly sourceId: string;
  readonly locator: string;
}

export interface CapabilityEvidence {
  readonly constraintId: CapabilityConstraintId;
  readonly targetVersion: string;
  readonly constraintClass: ConstraintClass;
  readonly reason: string;
  readonly sourceRef: CapabilitySourceRef;
}

export interface CapabilityAssessment {
  readonly constraintId: CapabilityConstraintId;
  readonly targetVersion: string;
  readonly constraintClass: ConstraintClass;
  readonly ruleId: RuleId;
  readonly applicability: string;
  readonly reason: string;
  readonly sourceRef: CapabilitySourceRef;
  readonly assessmentBasis:
    | "conservative_default"
    | "explicit_input_not_runtime_verified";
  readonly kaspCanBlock: false;
}

export interface CapabilityMatrix {
  readonly targetVersion: string;
  readonly entries: readonly CapabilityAssessment[];
}

export interface PaymentSourceEvidence {
  readonly reportedSource: PaymentSource;
  readonly observedAt: string;
  readonly sourceRef: EvidenceSource;
}

export interface PaymentSourcePolicySummary {
  readonly preferred: PaymentSource;
  readonly allowed: readonly ConcretePaymentSource[];
  readonly disallowed: readonly ConcretePaymentSource[];
}

export type PaymentSourceEvidenceStatus =
  | "not_provided"
  | "consistent_with_draft"
  | "inconsistent_with_draft"
  | "reported_unknown"
  | "conflicting";

export type PaymentSourceExternalConditionCode =
  | "confirm_disallowed_budgets_unavailable"
  | "confirm_other_budgets_not_used"
  | "confirm_runtime_selection"
  | "provide_source_evidence"
  | "reconcile_conflicting_evidence"
  | "reconcile_draft_evidence_mismatch";

export interface PaymentSourceExternalCondition {
  readonly code: PaymentSourceExternalConditionCode;
  readonly message: string;
}

export interface PaymentSourceAnalysis {
  readonly policy: PaymentSourcePolicySummary;
  readonly draftSource: PaymentSource;
  readonly evidenceStatus: PaymentSourceEvidenceStatus;
  readonly reportedSource: PaymentSource;
  readonly runtimeSource: "not_determined";
  readonly evidence: readonly PaymentSourceEvidence[];
  readonly externalConditions: readonly PaymentSourceExternalCondition[];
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
  readonly targetVersion?: string;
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
  readonly baselineStatus: "unapproved_draft_not_approval_baseline";
  readonly policyTrustStatus: PolicyTrustStatus;
  readonly budgetComparison: BudgetComparison;
  readonly ttlComparison: TtlComparison;
  readonly overallStatus: OverallStatus;
  readonly coverage: ReviewCoverage;
  readonly capabilityMatrix: CapabilityMatrix;
  readonly paymentSourceAnalysis: PaymentSourceAnalysis;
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

export interface ReviewOptions {
  readonly capabilityEvidence?: readonly CapabilityEvidence[];
  readonly paymentSourceEvidence?: readonly PaymentSourceEvidence[];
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
  paymentSourceEvidenceMissing: "KASP-SOURCE-004",
  paymentSourceEvidenceConflict: "KASP-SOURCE-005",
  paymentSourceEvidenceMismatch: "KASP-SOURCE-006",
  paymentSourceEvidenceUnknown: "KASP-SOURCE-007",
  draftMappingAssumed: "KASP-DRAFT-001",
  draftMappingUnknown: "KASP-DRAFT-002",
  capabilityEnforced: "KASP-CAPABILITY-001",
  capabilityRecordedOnly: "KASP-CAPABILITY-002",
  capabilityLocalOnly: "KASP-CAPABILITY-003",
  capabilityUnknownForVersion: "KASP-CAPABILITY-004",
} as const);

export type RuleId = (typeof RULE_IDS)[keyof typeof RULE_IDS];

const RULE_ID_VALUES = Object.freeze(Object.values(RULE_IDS));
if (new Set(RULE_ID_VALUES).size !== RULE_ID_VALUES.length) {
  throw new Error("KASP rule identifiers must be unique");
}
