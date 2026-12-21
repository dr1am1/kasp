import {
  MoneyError,
  assertBudgetLimits,
  assertCurrency,
  compareDecimals,
  compareTtl,
} from "../money.js";
import { constrainMatrix } from "./capabilities.js";
import { analyzePaymentSource, paymentSourceFindings } from "./payment-source.js";

import {
  RULE_IDS,
  type BudgetComparison,
  type CapabilityMatrix,
  type DraftInput,
  type EvidenceSource,
  type OverallStatus,
  type PolicyInput,
  type ReviewDraft,
  type ReviewFinding,
  type ReviewOptions,
  type ReviewOutcome,
  type ReviewCoverage,
  type TtlComparison,
} from "./types.js";

const POLICY_SOURCE = "policy";
const DRAFT_SOURCE = "draft";

function source(sourceId: string, evidencePath: string): EvidenceSource {
  return Object.freeze({ sourceId, evidencePath });
}

function finding(
  ruleId: ReviewFinding["ruleId"],
  severity: ReviewFinding["severity"],
  constraintClass: ReviewFinding["constraintClass"],
  expectedSource: EvidenceSource,
  actualSource: EvidenceSource,
  message: string,
): ReviewFinding {
  return Object.freeze({
    ruleId,
    severity,
    constraintClass,
    expectedSource,
    actualSource,
    message,
  });
}
function compareOrThrow(
  left: string,
  right: string,
  currency: string,
): -1 | 0 | 1 {
  return compareDecimals(left, right, currency, currency);
}

function invalidInput(message: string): MoneyError {
  return new MoneyError("REVIEW_INPUT_INVALID", message);
}

function validateInputs(policy: PolicyInput, draft: DraftInput): void {
  if (policy.policyId.length === 0 || draft.targetVersion.length === 0) {
    throw invalidInput("policyId and targetVersion must be non-empty");
  }
  if (policy.targetVersion !== undefined && policy.targetVersion.length === 0) {
    throw invalidInput("policy targetVersion must not be empty");
  }
  if (policy.ttlLimitSeconds <= 0 || draft.proposedTerms.ttlSeconds <= 0) {
    throw invalidInput("TTL values must be positive");
  }
  if (
    policy.trustStatus !== "trusted_copy_present" &&
    policy.trustStatus !== "unverified" &&
    policy.trustStatus !== "unknown"
  ) {
    throw invalidInput("policy trust status is not supported");
  }
  if (policy.paymentSourcePolicy.disallowed.includes("undetermined" as never)) {
    throw invalidInput("undetermined cannot be a disallowed payment source");
  }
  assertCurrency(policy.budgetLimits.currency);
  assertCurrency(draft.proposedTerms.currency);
  assertBudgetLimits(policy.budgetLimits);
  assertBudgetLimits(draft.proposedTerms);
}

function compareCurrency(
  policyCurrency: string,
  draftCurrency: string,
): "same" | "not_comparable" {
  return policyCurrency === draftCurrency ? "same" : "not_comparable";
}

function unverifiedPolicyFindings(
  policy: PolicyInput,
  draft: DraftInput,
): ReviewFinding[] {
  if (policy.trustStatus === "trusted_copy_present") {
    return [];
  }
  return [
    finding(
      RULE_IDS.policyUnverified,
      "warning",
      "local_only",
      source(POLICY_SOURCE, "/trust/trustedCopyStatus"),
      source(POLICY_SOURCE, "/trust/trustedCopyStatus"),
      policy.trustStatus === "unknown"
        ? "Policy trust is unknown; parsed limits are not a trusted baseline."
        : "Policy trusted-copy evidence is missing; parsed limits are unverified.",
    ),
  ];
}

function targetVersionFindings(
  policy: PolicyInput,
  draft: DraftInput,
): ReviewFinding[] {
  if (policy.targetVersion === draft.targetVersion) {
    return [];
  }
  return [
    finding(
      RULE_IDS.policyTargetMismatch,
      "warning",
      "unknown_for_version",
      source(POLICY_SOURCE, "/targetVersion"),
      source(DRAFT_SOURCE, "/targetVersion"),
      policy.targetVersion === undefined
        ? `Policy target version is unknown; draft target is ${draft.targetVersion}.`
        : `Policy target ${policy.targetVersion} differs from draft target ${draft.targetVersion}.`,
    ),
  ];
}

function mappingFindings(draft: DraftInput): ReviewFinding[] {
  if (draft.adapter.mappingStatus === "verified") {
    return [];
  }
  if (draft.adapter.mappingStatus === "assumed") {
    return [
      finding(
        RULE_IDS.draftMappingAssumed,
        "warning",
        "unknown_for_version",
        source(DRAFT_SOURCE, "/adapter/adapterVersion"),
        source(DRAFT_SOURCE, "/adapter/mappingStatus"),
        "Draft mapping is assumed, not verified; the comparison is local and version-bounded.",
      ),
    ];
  }
  return [
    finding(
      RULE_IDS.draftMappingUnknown,
      "warning",
      "unknown_for_version",
      source(DRAFT_SOURCE, "/adapter/sourceDocumentVersion"),
      source(DRAFT_SOURCE, "/adapter/mappingStatus"),
      "Draft mapping is unknown; field meaning and runtime enforcement are not established.",
    ),
  ];
}

interface BudgetResult {
  readonly comparison: BudgetComparison;
  readonly findings: ReviewFinding[];
  readonly limitation: string | undefined;
}

function compareBudgets(policy: PolicyInput, draft: DraftInput): BudgetResult {
  const policyCurrency = policy.budgetLimits.currency;
  const draftCurrency = draft.proposedTerms.currency;

  if (compareCurrency(policyCurrency, draftCurrency) === "not_comparable") {
    return {
      comparison: "not_comparable",
      findings: [
        finding(
          RULE_IDS.currencyMismatch,
          "warning",
          "local_only",
          source(POLICY_SOURCE, "/budgetLimits/currency"),
          source(DRAFT_SOURCE, "/proposedTerms/currency"),
          `Policy limits use ${policyCurrency}; draft limits use ${draftCurrency}.`,
        ),
      ],
      limitation: "Cross-currency limits were not compared or converted.",
    };
  }

  try {
    const perCall =
      compareOrThrow(
        draft.proposedTerms.perCallLimit,
        policy.budgetLimits.perCallLimit,
        policyCurrency,
      );
    const total = compareOrThrow(
      draft.proposedTerms.totalLimit,
      policy.budgetLimits.totalLimit,
      policyCurrency,
    );
    const findings: ReviewFinding[] = [];
    const expectedPerCall = source(POLICY_SOURCE, "/budgetLimits/perCallLimit");
    const actualPerCall = source(DRAFT_SOURCE, "/proposedTerms/perCallLimit");
    const expectedTotal = source(POLICY_SOURCE, "/budgetLimits/totalLimit");
    const actualTotal = source(DRAFT_SOURCE, "/proposedTerms/totalLimit");

    if (perCall > 0) {
      findings.push(
        finding(
          RULE_IDS.perCallExceeded,
          "error",
          "local_only",
          expectedPerCall,
          actualPerCall,
          "Draft per-call limit exceeds the user's declared per-call limit.",
        ),
      );
    }
    if (total > 0) {
      findings.push(
        finding(
          RULE_IDS.totalExceeded,
          "error",
          "local_only",
          expectedTotal,
          actualTotal,
          "Draft total limit exceeds the user's declared total limit.",
        ),
      );
    }
    if (perCall === 0) {
      findings.push(
        finding(
          RULE_IDS.perCallEqual,
          "info",
          "local_only",
          expectedPerCall,
          actualPerCall,
          "Draft per-call limit equals the user's declared per-call limit.",
        ),
      );
    }
    if (total === 0) {
      findings.push(
        finding(
          RULE_IDS.totalEqual,
          "info",
          "local_only",
          expectedTotal,
          actualTotal,
          "Draft total limit equals the user's declared total limit.",
        ),
      );
    }
    if (perCall < 0) {
      findings.push(
        finding(
          RULE_IDS.perCallBelowPolicy,
          "info",
          "local_only",
          expectedPerCall,
          actualPerCall,
          "Draft per-call limit is more conservative than the user's declared limit.",
        ),
      );
    }
    if (total < 0) {
      findings.push(
        finding(
          RULE_IDS.totalBelowPolicy,
          "info",
          "local_only",
          expectedTotal,
          actualTotal,
          "Draft total limit is more conservative than the user's declared limit.",
        ),
      );
    }

    return {
      comparison:
        perCall > 0 || total > 0
          ? "discrepancy_detected"
          : "within_declared_limits",
      findings,
      limitation: undefined,
    };
  } catch (error) {
    if (!(error instanceof MoneyError)) {
      throw error;
    }
    return {
      comparison: "indeterminate",
      findings: [
        finding(
          RULE_IDS.budgetNotComparable,
          "warning",
          "local_only",
          source(POLICY_SOURCE, "/budgetLimits"),
          source(DRAFT_SOURCE, "/proposedTerms"),
          `Budget comparison could not be completed: ${error.code}.`,
        ),
      ],
      limitation: "At least one budget field could not be compared exactly.",
    };
  }
}

interface TtlResult {
  readonly comparison: TtlComparison;
  readonly exceeded: boolean;
  readonly findings: ReviewFinding[];
}

function ttlComparison(policy: PolicyInput, draft: DraftInput): TtlResult {
  try {
    const comparison = compareTtl(
      draft.proposedTerms.ttlSeconds,
      policy.ttlLimitSeconds,
    );
    if (comparison <= 0) {
      return {
        comparison: "within_declared_limit",
        exceeded: false,
        findings: [],
      };
    }
  } catch (error) {
    if (!(error instanceof MoneyError)) {
      throw error;
    }
    return {
      comparison: "indeterminate",
      exceeded: false,
      findings: [
        finding(
          RULE_IDS.ttlNotComparable,
          "warning",
          "local_only",
          source(POLICY_SOURCE, "/ttlLimitSeconds"),
          source(DRAFT_SOURCE, "/proposedTerms/ttlSeconds"),
          `TTL comparison could not be completed: ${error.code}.`,
        ),
      ],
    };
  }
  return {
    comparison: "exceeded",
    exceeded: true,
    findings: [
      finding(
        RULE_IDS.ttlExceeded,
        "error",
        "local_only",
        source(POLICY_SOURCE, "/ttlLimitSeconds"),
        source(DRAFT_SOURCE, "/proposedTerms/ttlSeconds"),
        "Draft TTL exceeds the user's declared TTL limit.",
      ),
    ],
  };
}

function capabilityFindings(matrix: CapabilityMatrix): ReviewFinding[] {
  return matrix.entries
    .filter(
      (entry) => entry.assessmentBasis === "explicit_input_not_runtime_verified",
    )
    .map((entry) => {
      const evidenceSource = {
        sourceId: entry.sourceRef.sourceId,
        evidencePath: entry.sourceRef.locator.startsWith("/")
          ? entry.sourceRef.locator
          : `/capabilityMatrix/${entry.constraintId}`,
      };
      return finding(
        entry.ruleId,
        entry.constraintClass === "unknown_for_version" ? "warning" : "info",
        entry.constraintClass,
        evidenceSource,
        evidenceSource,
        `${entry.constraintId}: ${entry.reason}`,
      );
    });
}

function determineOutcome(
  policyTrust: PolicyInput["trustStatus"],
  budget: BudgetComparison,
  ttl: TtlComparison,
): ReviewOutcome {
  if (
    budget === "indeterminate" ||
    budget === "not_evaluated" ||
    budget === "not_comparable" ||
    ttl === "indeterminate"
  ) {
    return "indeterminate";
  }
  if (policyTrust !== "trusted_copy_present") {
    return "completed_with_unverified_policy";
  }
  return "completed";
}

function determineOverallStatus(
  policy: PolicyInput,
  draft: DraftInput,
  budget: BudgetComparison,
  ttl: TtlComparison,
  findings: readonly ReviewFinding[],
  sourceAnalysis: ReturnType<typeof analyzePaymentSource>,
): OverallStatus {
  if (
    budget === "indeterminate" ||
    budget === "not_evaluated" ||
    budget === "not_comparable" ||
    ttl === "indeterminate"
  ) {
    return "indeterminate";
  }
  if (findings.some((item) => item.severity === "error")) {
    return "local_conflict_detected";
  }
  if (
    policy.trustStatus !== "trusted_copy_present" ||
    policy.targetVersion === undefined ||
    policy.targetVersion !== draft.targetVersion ||
    draft.adapter.mappingStatus !== "verified" ||
    draft.proposedTerms.paymentSource === "undetermined" ||
    sourceAnalysis.evidenceStatus === "not_provided" ||
    sourceAnalysis.evidenceStatus === "reported_unknown" ||
    sourceAnalysis.evidenceStatus === "conflicting" ||
    sourceAnalysis.evidenceStatus === "inconsistent_with_draft"
  ) {
    return "indeterminate";
  }
  return "no_local_conflict_in_covered_fields";
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

/** Reviews a parsed, versioned policy against an unapproved draft. No I/O or clock access. */
export function reviewPolicyAndDraft(
  policy: PolicyInput,
  draft: DraftInput,
  options: ReviewOptions = {},
): ReviewDraft {
  validateInputs(policy, draft);

  const budget = compareBudgets(policy, draft);
  const ttl = ttlComparison(policy, draft);
  const capabilityMatrix = constrainMatrix(
    draft.targetVersion,
    options.capabilityEvidence,
  );
  const sourceAnalysis = analyzePaymentSource(
    policy,
    draft,
    options.paymentSourceEvidence,
  );
  const findings = [
    ...unverifiedPolicyFindings(policy, draft),
    ...targetVersionFindings(policy, draft),
    ...budget.findings,
    ...ttl.findings,
    ...paymentSourceFindings(policy, draft, sourceAnalysis),
    ...capabilityFindings(capabilityMatrix),
    ...mappingFindings(draft),
  ].sort((left, right) =>
    left.ruleId < right.ruleId ? -1 : left.ruleId > right.ruleId ? 1 : 0,
  );

  const limitations = uniqueSorted([
    "KASP compared user-declared policy fields with an unapproved draft; it does not approve or execute it.",
    "Payment-source and budget findings are local checks, not proof of Passport enforcement.",
    ...(budget.limitation === undefined ? [] : [budget.limitation]),
    ...(draft.adapter.mappingStatus === "verified"
      ? []
      : ["Draft mapping is not verified for the target runtime."]),
  ]);
  const coverage: ReviewCoverage = Object.freeze({
    compared: Object.freeze([
      "budget.perCallLimit",
      "budget.totalLimit",
      "ttl.seconds",
      "paymentSource",
      "adapter.mappingStatus",
    ]),
    notModeled: Object.freeze([
      "priceBuffer",
      "callCount",
      "rounding",
      "routingCost",
      "quoteAsset",
    ]),
  });

  return Object.freeze({
    policyId: policy.policyId,
    targetVersion: draft.targetVersion,
    baselineStatus: "unapproved_draft_not_approval_baseline" as const,
    policyTrustStatus: policy.trustStatus,
    budgetComparison: budget.comparison,
    ttlComparison: ttl.comparison,
    overallStatus: determineOverallStatus(
      policy,
      draft,
      budget.comparison,
      ttl.comparison,
      findings,
      sourceAnalysis,
    ),
    coverage,
    capabilityMatrix,
    paymentSourceAnalysis: sourceAnalysis,
    outcome: determineOutcome(
      policy.trustStatus,
      budget.comparison,
      ttl.comparison,
    ),
    findings: Object.freeze(findings),
    limitations: Object.freeze(limitations),
  });
}
