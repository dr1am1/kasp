import {
  RULE_IDS,
  type EvidenceSource,
  type PaymentSource,
  type PaymentSourceAnalysis,
  type PaymentSourceEvidence,
  type PaymentSourceEvidenceStatus,
  type PaymentSourceExternalCondition,
  type PaymentSourcePolicySummary,
  type PolicyInput,
  type DraftInput,
  type ReviewFinding,
} from "./types.js";

function freezeConditions(
  conditions: readonly PaymentSourceExternalCondition[],
): readonly PaymentSourceExternalCondition[] {
  return Object.freeze(
    conditions.map((condition) => Object.freeze({ ...condition })),
  );
}

function evidenceStatus(
  draftSource: PaymentSource,
  evidence: readonly PaymentSourceEvidence[],
): PaymentSourceEvidenceStatus {
  if (evidence.length === 0) {
    return "not_provided";
  }
  const uniqueSources = new Set(evidence.map((item) => item.reportedSource));
  if (uniqueSources.size > 1) {
    return "conflicting";
  }
  const reported = evidence[0]?.reportedSource;
  if (reported === "undetermined") {
    return "reported_unknown";
  }
  return reported === draftSource
    ? "consistent_with_draft"
    : "inconsistent_with_draft";
}

function policySummary(policy: PolicyInput): PaymentSourcePolicySummary {
  const allConcrete = [
    "allowance",
    "separate_session",
    "other",
  ] as const;
  return Object.freeze({
    preferred: policy.paymentSourcePolicy.preferred,
    allowed: Object.freeze(
      allConcrete.filter(
        (source) => !policy.paymentSourcePolicy.disallowed.includes(source),
      ),
    ),
    disallowed: Object.freeze([...policy.paymentSourcePolicy.disallowed]),
  });
}

function condition(
  code: PaymentSourceExternalCondition["code"],
  message: string,
): PaymentSourceExternalCondition {
  return Object.freeze({ code, message });
}

function externalConditions(
  policy: PolicyInput,
  draft: DraftInput,
  status: PaymentSourceEvidenceStatus,
): readonly PaymentSourceExternalCondition[] {
  const conditions: PaymentSourceExternalCondition[] = [];

  if (draft.proposedTerms.paymentSource === "undetermined") {
    conditions.push(
      condition(
        "confirm_runtime_selection",
        "The actual payment source must be confirmed in Passport or the account configuration.",
      ),
    );
  }
  if (status === "not_provided") {
    conditions.push(
      condition(
        "provide_source_evidence",
        "No externally observed Allowance or session state was supplied; the draft source is not proof.",
      ),
    );
  }
  if (status === "conflicting") {
    conditions.push(
      condition(
        "reconcile_conflicting_evidence",
        "The supplied source evidence reports conflicting payment sources.",
      ),
    );
  }
  if (status === "inconsistent_with_draft") {
    conditions.push(
      condition(
        "reconcile_draft_evidence_mismatch",
        "The supplied source evidence does not match the draft source.",
      ),
    );
  }
  if (status === "reported_unknown") {
    conditions.push(
      condition(
        "confirm_runtime_selection",
        "Supplied source evidence says the payment source is unknown; it must be confirmed externally.",
      ),
    );
  }
  if (draft.proposedTerms.paymentSource === "separate_session") {
    conditions.push(
      condition(
        "confirm_other_budgets_not_used",
        "A separate-session draft does not prove that Allowance or other budgets are closed.",
      ),
    );
  }
  if (policy.paymentSourcePolicy.disallowed.length > 0) {
    conditions.push(
      condition(
        "confirm_disallowed_budgets_unavailable",
        "The target runtime must be separately checked for use of budget sources the user disallowed.",
      ),
    );
  }
  if (policy.paymentSourcePolicy.preferred === "other") {
    conditions.push(
      condition(
        "confirm_other_budgets_not_used",
        "An 'other' preference does not identify or close any budget source without external evidence.",
      ),
    );
  }
  return Object.freeze(
    conditions.filter(
      (candidate, index, all) =>
        all.findIndex((other) => other.code === candidate.code) === index,
    ),
  );
}

/** Analyzes source intent and explicit evidence without querying Passport. */
export function analyzePaymentSource(
  policy: PolicyInput,
  draft: DraftInput,
  evidence: readonly PaymentSourceEvidence[] = [],
): PaymentSourceAnalysis {
  const draftSource = draft.proposedTerms.paymentSource;
  const status = evidenceStatus(draftSource, evidence);
  const reportedSource =
    status === "conflicting" || status === "not_provided"
      ? "undetermined"
      : evidence[0]?.reportedSource ?? "undetermined";
  const conditions = externalConditions(policy, draft, status);

  return Object.freeze({
    policy: policySummary(policy),
    draftSource,
    evidenceStatus: status,
    reportedSource,
    runtimeSource: "not_determined" as const,
    evidence: Object.freeze(
      evidence.map((item) =>
        Object.freeze({
          ...item,
          sourceRef: Object.freeze({ ...item.sourceRef }),
        }),
      ),
    ),
    externalConditions: freezeConditions(conditions),
  });
}

export function paymentSourceFindings(
  policy: PolicyInput,
  draft: DraftInput,
  analysis: PaymentSourceAnalysis,
): ReviewFinding[] {
  const draftSource = draft.proposedTerms.paymentSource;
  const findings: ReviewFinding[] = [];
  const expected = "policy";
  const actual = "draft";
  const policyPath = "/paymentSourcePolicy/preferred";
  const draftPath = "/proposedTerms/paymentSource";

  if (draftSource === "undetermined") {
    findings.push(
      finding(
        RULE_IDS.paymentSourceUndetermined,
        "warning",
        "local_only",
        { sourceId: expected, evidencePath: policyPath },
        { sourceId: actual, evidencePath: draftPath },
        "Draft payment source is undetermined; a session draft does not prove which budget will be used.",
      ),
    );
  } else if (policy.paymentSourcePolicy.disallowed.includes(draftSource)) {
    findings.push(
      finding(
        RULE_IDS.paymentSourceDisallowed,
        "error",
        "local_only",
        { sourceId: expected, evidencePath: "/paymentSourcePolicy/disallowed" },
        { sourceId: actual, evidencePath: draftPath },
        `Draft payment source ${draftSource} is disallowed by the user's policy.`,
      ),
    );
  } else if (policy.paymentSourcePolicy.preferred !== draftSource) {
    findings.push(
      finding(
        RULE_IDS.paymentSourceNotPreferred,
        "info",
        "local_only",
        { sourceId: expected, evidencePath: policyPath },
        { sourceId: actual, evidencePath: draftPath },
        `Draft payment source ${draftSource} is allowed but is not the preferred ${policy.paymentSourcePolicy.preferred}.`,
      ),
    );
  }

  if (analysis.evidenceStatus === "not_provided") {
    findings.push(
      finding(
        RULE_IDS.paymentSourceEvidenceMissing,
        "warning",
        "local_only",
        { sourceId: expected, evidencePath: "/paymentSourcePolicy/allowed" },
        { sourceId: actual, evidencePath: draftPath },
        "No externally observed payment-source state was supplied; the draft source is not proof.",
      ),
    );
  } else if (analysis.evidenceStatus === "conflicting") {
    findings.push(
      finding(
        RULE_IDS.paymentSourceEvidenceConflict,
        "warning",
        "local_only",
        { sourceId: expected, evidencePath: "/paymentSourcePolicy/allowed" },
        { sourceId: "payment-source-evidence", evidencePath: "/reportedSource" },
        "Supplied source evidence conflicts with itself; no runtime payment source was inferred.",
      ),
    );
  } else if (analysis.evidenceStatus === "inconsistent_with_draft") {
    findings.push(
      finding(
        RULE_IDS.paymentSourceEvidenceMismatch,
        "warning",
        "local_only",
        { sourceId: actual, evidencePath: draftPath },
        { sourceId: "payment-source-evidence", evidencePath: "/reportedSource" },
        "Supplied source evidence does not match the draft source; this is a local discrepancy.",
      ),
    );
  } else if (analysis.evidenceStatus === "reported_unknown") {
    findings.push(
      finding(
        RULE_IDS.paymentSourceEvidenceUnknown,
        "warning",
        "local_only",
        { sourceId: expected, evidencePath: "/paymentSourcePolicy/allowed" },
        { sourceId: "payment-source-evidence", evidencePath: "/reportedSource" },
        "Supplied source evidence reports an unknown source; no runtime payment source was inferred.",
      ),
    );
  }
  return findings;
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
    expectedSource: Object.freeze({ ...expectedSource }),
    actualSource: Object.freeze({ ...actualSource }),
    message,
  });
}
