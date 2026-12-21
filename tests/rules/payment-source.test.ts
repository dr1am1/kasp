import assert from "node:assert/strict";
import test from "node:test";

import { analyzePaymentSource } from "../../src/rules/payment-source.js";
import {
  RULE_IDS,
  type DisallowedPaymentSource,
  type DraftInput,
  type PaymentSource,
  type PaymentSourceEvidence,
  type PolicyInput,
} from "../../src/rules/types.js";
import { reviewPolicyAndDraft } from "../../src/rules/review.js";

function policy(
  paymentSourcePolicy: {
    readonly preferred: PaymentSource;
    readonly disallowed: readonly DisallowedPaymentSource[];
  },
): PolicyInput {
  return {
    policyId: "synthetic-policy-source-001",
    targetVersion: "synthetic-kite-2026-12",
    trustStatus: "trusted_copy_present",
    budgetLimits: {
      currency: "USDC",
      perCallLimit: "0.25",
      totalLimit: "2.00",
    },
    ttlLimitSeconds: 3600,
    paymentSourcePolicy,
  };
}

function draft(paymentSource: DraftInput["proposedTerms"]["paymentSource"]): DraftInput {
  return {
    sourceType: "unapproved_draft",
    baselineEligible: false,
    targetVersion: "synthetic-kite-2026-12",
    adapter: {
      adapterVersion: "0.1.0",
      sourceDocumentVersion: "kasp.draft.v1",
      mappingStatus: "verified",
    },
    proposedTerms: {
      currency: "USDC",
      perCallLimit: "0.25",
      totalLimit: "2.00",
      ttlSeconds: 3600,
      paymentSource,
    },
  };
}

function evidence(
  reportedSource: PaymentSourceEvidence["reportedSource"],
): PaymentSourceEvidence {
  return {
    reportedSource,
    observedAt: "2026-12-20T00:00:00Z",
    sourceRef: {
      sourceId: "synthetic-source-observation",
      evidencePath: "/reportedSource",
    },
  };
}

test("policy source summary separates allowed, disallowed, and preferred", () => {
  const sourcePolicy = {
    preferred: "separate_session" as const,
    disallowed: ["allowance" as const],
  };
  const analysis = analyzePaymentSource(
    policy(sourcePolicy),
    draft("separate_session"),
  );
  assert.equal(analysis.policy.preferred, "separate_session");
  assert.deepEqual(analysis.policy.allowed, ["separate_session", "other"]);
  assert.deepEqual(analysis.policy.disallowed, ["allowance"]);
  assert.equal(analysis.draftSource, "separate_session");
  assert.equal(analysis.runtimeSource, "not_determined");
});

test("Allowance and separate-session intent are never conflated", () => {
  const allowance = analyzePaymentSource(
    policy({ preferred: "allowance", disallowed: [] }),
    draft("allowance"),
  );
  const separate = analyzePaymentSource(
    policy({ preferred: "separate_session", disallowed: [] }),
    draft("separate_session"),
  );
  assert.equal(allowance.draftSource, "allowance");
  assert.equal(separate.draftSource, "separate_session");
  assert.notEqual(allowance.draftSource, separate.draftSource);
  assert.ok(
    separate.externalConditions.some(
      (condition) => condition.code === "confirm_other_budgets_not_used",
    ),
  );
});

test("other and undetermined draft sources remain distinct", () => {
  const other = analyzePaymentSource(
    policy({ preferred: "other", disallowed: [] }),
    draft("other"),
  );
  const unknown = analyzePaymentSource(
    policy({ preferred: "separate_session", disallowed: [] }),
    draft("undetermined"),
  );
  assert.equal(other.draftSource, "other");
  assert.equal(unknown.draftSource, "undetermined");
  assert.ok(
    other.externalConditions.some(
      (condition) => condition.code === "confirm_other_budgets_not_used",
    ),
  );
  assert.ok(
    unknown.externalConditions.some(
      (condition) => condition.code === "confirm_runtime_selection",
    ),
  );
});

test("a separate-session draft explicitly does not close other budgets", () => {
  const analysis = analyzePaymentSource(
    policy({ preferred: "separate_session", disallowed: ["allowance"] }),
    draft("separate_session"),
  );
  assert.match(
    analysis.externalConditions
      .find((condition) => condition.code === "confirm_other_budgets_not_used")
      ?.message ?? "",
    /does not prove/,
  );
  assert.ok(
    analysis.externalConditions.some(
      (condition) =>
        condition.code === "confirm_disallowed_budgets_unavailable",
    ),
  );
});

test("missing source evidence is reported without inferring a source", () => {
  const analysis = analyzePaymentSource(
    policy({ preferred: "separate_session", disallowed: [] }),
    draft("separate_session"),
  );
  assert.equal(analysis.evidenceStatus, "not_provided");
  assert.equal(analysis.reportedSource, "undetermined");
  assert.equal(analysis.runtimeSource, "not_determined");
  assert.ok(
    analysis.externalConditions.some(
      (condition) => condition.code === "provide_source_evidence",
    ),
  );
});

test("explicit reported source is kept as evidence, not runtime truth", () => {
  const analysis = analyzePaymentSource(
    policy({ preferred: "separate_session", disallowed: [] }),
    draft("separate_session"),
    [evidence("separate_session")],
  );
  assert.equal(analysis.evidenceStatus, "consistent_with_draft");
  assert.equal(analysis.reportedSource, "separate_session");
  assert.equal(analysis.runtimeSource, "not_determined");
  assert.equal(analysis.evidence[0]?.reportedSource, "separate_session");
});

test("evidence that reports an unknown source remains unknown", () => {
  const analysis = analyzePaymentSource(
    policy({ preferred: "separate_session", disallowed: [] }),
    draft("separate_session"),
    [evidence("undetermined")],
  );
  assert.equal(analysis.evidenceStatus, "reported_unknown");
  assert.equal(analysis.runtimeSource, "not_determined");
  assert.ok(
    analysis.externalConditions.some(
      (condition) => condition.code === "confirm_runtime_selection",
    ),
  );
});

test("evidence mismatch and conflicting evidence are distinct", () => {
  const mismatch = analyzePaymentSource(
    policy({ preferred: "separate_session", disallowed: [] }),
    draft("separate_session"),
    [evidence("allowance")],
  );
  const conflict = analyzePaymentSource(
    policy({ preferred: "separate_session", disallowed: [] }),
    draft("separate_session"),
    [evidence("allowance"), evidence("separate_session")],
  );
  assert.equal(mismatch.evidenceStatus, "inconsistent_with_draft");
  assert.equal(conflict.evidenceStatus, "conflicting");
  assert.ok(
    mismatch.externalConditions.some(
      (condition) => condition.code === "reconcile_draft_evidence_mismatch",
    ),
  );
  assert.ok(
    conflict.externalConditions.some(
      (condition) => condition.code === "reconcile_conflicting_evidence",
    ),
  );
});

test("review keeps missing source evidence indeterminate with a warning", () => {
  const result = reviewPolicyAndDraft(
    policy({ preferred: "separate_session", disallowed: ["allowance"] }),
    draft("separate_session"),
  );
  assert.equal(result.paymentSourceAnalysis.evidenceStatus, "not_provided");
  assert.equal(result.overallStatus, "indeterminate");
  assert.ok(
    result.findings.some(
      (item) => item.ruleId === RULE_IDS.paymentSourceEvidenceMissing,
    ),
  );
});

test("review only reports no local conflict with matching source evidence", () => {
  const result = reviewPolicyAndDraft(
    policy({ preferred: "separate_session", disallowed: ["allowance"] }),
    draft("separate_session"),
    { paymentSourceEvidence: [evidence("separate_session")] },
  );
  assert.equal(result.paymentSourceAnalysis.evidenceStatus, "consistent_with_draft");
  assert.equal(result.overallStatus, "no_local_conflict_in_covered_fields");
  assert.equal(
    result.paymentSourceAnalysis.externalConditions.some(
      (condition) => condition.code === "confirm_other_budgets_not_used",
    ),
    true,
  );
});

test("source analysis does not mutate evidence arrays", () => {
  const input = [evidence("allowance")];
  const snapshot = structuredClone(input);
  analyzePaymentSource(
    policy({ preferred: "allowance", disallowed: [] }),
    draft("allowance"),
    input,
  );
  assert.deepEqual(input, snapshot);
});

test("D4 analysis does not raise or rewrite the user's budget ceiling", () => {
  const inputPolicy = policy({
    preferred: "separate_session",
    disallowed: ["allowance"],
  });
  const inputDraft = draft("separate_session");
  const policySnapshot = structuredClone(inputPolicy);
  const draftSnapshot = structuredClone(inputDraft);
  const result = reviewPolicyAndDraft(inputPolicy, inputDraft, {
    paymentSourceEvidence: [evidence("separate_session")],
  });

  assert.deepEqual(inputPolicy, policySnapshot);
  assert.deepEqual(inputDraft, draftSnapshot);
  assert.equal(result.paymentSourceAnalysis.policy.preferred, "separate_session");
  assert.equal(result.budgetComparison, "within_declared_limits");
});
