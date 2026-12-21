import assert from "node:assert/strict";
import test from "node:test";

import { RULE_IDS, type DraftInput, type PolicyInput } from "../../src/rules/types.js";
import { reviewPolicyAndDraft } from "../../src/rules/review.js";

function policy(overrides: Partial<PolicyInput> = {}): PolicyInput {
  return {
    policyId: "synthetic-policy-001",
    targetVersion: "synthetic-kite-2026-12",
    trustStatus: "trusted_copy_present",
    budgetLimits: {
      currency: "USDC",
      perCallLimit: "0.25",
      totalLimit: "2.00",
    },
    ttlLimitSeconds: 3600,
    paymentSourcePolicy: {
      preferred: "separate_session",
      disallowed: ["allowance"],
    },
    ...overrides,
  };
}

function draft(overrides: {
  mappingStatus?: DraftInput["adapter"]["mappingStatus"];
  proposedTerms?: Partial<DraftInput["proposedTerms"]>;
} = {}): DraftInput {
  return {
    sourceType: "unapproved_draft",
    baselineEligible: false,
    targetVersion: "synthetic-kite-2026-12",
    adapter: {
      adapterVersion: "0.1.0",
      sourceDocumentVersion: "kasp.draft.v1",
      mappingStatus: overrides.mappingStatus ?? "verified",
    },
    proposedTerms: {
      currency: "USDC",
      perCallLimit: "0.25",
      totalLimit: "2.00",
      ttlSeconds: 3600,
      paymentSource: "separate_session",
      ...overrides.proposedTerms,
    },
  };
}

function rules(result: ReturnType<typeof reviewPolicyAndDraft>): string[] {
  return result.findings.map((item) => item.ruleId);
}

test("equal per-call, total, and TTL boundaries are within declared limits", () => {
  const inputPolicy = policy();
  const inputDraft = draft();
  const result = reviewPolicyAndDraft(inputPolicy, inputDraft);

  assert.equal(result.budgetComparison, "within_declared_limits");
  assert.equal(result.ttlComparison, "within_declared_limit");
  assert.equal(result.overallStatus, "indeterminate");
  assert.equal(result.paymentSourceAnalysis.evidenceStatus, "not_provided");
  assert.equal(result.outcome, "completed");
  assert.deepEqual(rules(result), [
    RULE_IDS.perCallEqual,
    RULE_IDS.totalEqual,
    RULE_IDS.paymentSourceEvidenceMissing,
  ]);
  assert.ok(
    result.findings
      .filter((item) => item.ruleId !== RULE_IDS.paymentSourceEvidenceMissing)
      .every((item) => item.severity === "info"),
  );
  assert.equal(
    result.findings.find(
      (item) => item.ruleId === RULE_IDS.paymentSourceEvidenceMissing,
    )?.severity,
    "warning",
  );
});

test("draft per-call above policy is a hard local conflict", () => {
  const result = reviewPolicyAndDraft(
    policy(),
    draft({ proposedTerms: { perCallLimit: "0.250001" } }),
  );
  assert.equal(result.budgetComparison, "discrepancy_detected");
  assert.equal(result.overallStatus, "local_conflict_detected");
  assert.ok(rules(result).includes(RULE_IDS.perCallExceeded));
  assert.equal(
    result.findings.find((item) => item.ruleId === RULE_IDS.perCallExceeded)?.severity,
    "error",
  );
});

test("draft total above policy is a hard local conflict", () => {
  const result = reviewPolicyAndDraft(
    policy(),
    draft({ proposedTerms: { totalLimit: "2.000001" } }),
  );
  assert.equal(result.budgetComparison, "discrepancy_detected");
  assert.equal(result.overallStatus, "local_conflict_detected");
  assert.equal(
    result.findings.find((item) => item.ruleId === RULE_IDS.totalExceeded)?.severity,
    "error",
  );
});

test("draft TTL above policy is a hard local conflict", () => {
  const result = reviewPolicyAndDraft(
    policy(),
    draft({ proposedTerms: { ttlSeconds: 3601 } }),
  );
  assert.equal(result.ttlComparison, "exceeded");
  assert.equal(result.overallStatus, "local_conflict_detected");
  assert.equal(
    result.findings.find((item) => item.ruleId === RULE_IDS.ttlExceeded)?.severity,
    "error",
  );
  assert.equal(result.budgetComparison, "within_declared_limits");
});

test("different currencies are not compared or converted", () => {
  const result = reviewPolicyAndDraft(
    policy(),
    draft({ proposedTerms: { currency: "USDT", perCallLimit: "0.01" } }),
  );
  assert.equal(result.budgetComparison, "not_comparable");
  assert.equal(result.outcome, "indeterminate");
  assert.equal(result.overallStatus, "indeterminate");
  assert.ok(rules(result).includes(RULE_IDS.currencyMismatch));
  assert.ok(!rules(result).includes(RULE_IDS.perCallExceeded));
  assert.ok(result.limitations.some((item) => item.includes("Cross-currency")));
});

test("disallowed payment source is a hard local conflict", () => {
  const result = reviewPolicyAndDraft(
    policy(),
    draft({ proposedTerms: { paymentSource: "allowance" } }),
  );
  assert.equal(
    result.findings.find((item) => item.ruleId === RULE_IDS.paymentSourceDisallowed)
      ?.constraintClass,
    "local_only",
  );
  assert.ok(rules(result).includes(RULE_IDS.paymentSourceDisallowed));
  assert.equal(result.overallStatus, "local_conflict_detected");
});

test("allowed non-preferred payment source is informational", () => {
  const result = reviewPolicyAndDraft(
    policy(),
    draft({ proposedTerms: { paymentSource: "other" } }),
  );
  const item = result.findings.find(
    (entry) => entry.ruleId === RULE_IDS.paymentSourceNotPreferred,
  );
  assert.equal(item?.severity, "info");
  assert.equal(result.budgetComparison, "within_declared_limits");
  assert.ok(!rules(result).includes(RULE_IDS.paymentSourceDisallowed));
});

test("undetermined payment source does not prove a session-only budget", () => {
  const result = reviewPolicyAndDraft(
    policy(),
    draft({ proposedTerms: { paymentSource: "undetermined" } }),
  );
  const item = result.findings.find(
    (entry) => entry.ruleId === RULE_IDS.paymentSourceUndetermined,
  );
  assert.equal(item?.severity, "warning");
  assert.match(item?.message ?? "", /does not prove/);
});

test("assumed mapping is explicit and never labeled verified", () => {
  const result = reviewPolicyAndDraft(policy(), draft({ mappingStatus: "assumed" }));
  const item = result.findings.find(
    (entry) => entry.ruleId === RULE_IDS.draftMappingAssumed,
  );
  assert.equal(item?.constraintClass, "unknown_for_version");
  assert.match(item?.message ?? "", /not verified/);
  assert.ok(result.limitations.some((entry) => entry.includes("not verified")));
});

test("unknown mapping is distinct from assumed mapping", () => {
  const result = reviewPolicyAndDraft(policy(), draft({ mappingStatus: "unknown" }));
  assert.ok(rules(result).includes(RULE_IDS.draftMappingUnknown));
  assert.ok(!rules(result).includes(RULE_IDS.draftMappingAssumed));
  assert.equal(
    result.findings.find((item) => item.ruleId === RULE_IDS.draftMappingUnknown)
      ?.constraintClass,
    "unknown_for_version",
  );
});

test("lower draft budgets are informational, not a risk", () => {
  const result = reviewPolicyAndDraft(
    policy(),
    draft({ proposedTerms: { perCallLimit: "0.10", totalLimit: "1.00" } }),
  );
  assert.equal(result.budgetComparison, "within_declared_limits");
  assert.ok(rules(result).includes(RULE_IDS.perCallBelowPolicy));
  assert.ok(rules(result).includes(RULE_IDS.totalBelowPolicy));
  assert.ok(
    result.findings
      .filter((item) => item.ruleId === RULE_IDS.perCallBelowPolicy)
      .every((item) => item.severity === "info"),
  );
});

test("unverified policy downgrades the outcome but keeps local findings", () => {
  const result = reviewPolicyAndDraft(
    policy({ trustStatus: "unverified" }),
    draft({ proposedTerms: { perCallLimit: "0.01" } }),
  );
  assert.equal(result.outcome, "completed_with_unverified_policy");
  assert.equal(result.overallStatus, "indeterminate");
  assert.ok(rules(result).includes(RULE_IDS.policyUnverified));
});

test("findings sort by ruleId and output is deterministic", () => {
  const inputPolicy = policy();
  const inputDraft = draft({
    mappingStatus: "unknown",
    proposedTerms: {
      perCallLimit: "9",
      totalLimit: "9",
      ttlSeconds: 7200,
      paymentSource: "allowance",
    },
  });
  const first = reviewPolicyAndDraft(inputPolicy, inputDraft);
  const second = reviewPolicyAndDraft(inputPolicy, inputDraft);
  assert.deepEqual(first, second);
  assert.deepEqual(
    rules(first),
    [...rules(first)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)),
  );
  assert.equal(first.overallStatus, "local_conflict_detected");
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test("reviewing does not rewrite the policy or draft inputs", () => {
  const inputPolicy = policy();
  const inputDraft = draft({ proposedTerms: { totalLimit: "1.50" } });
  const policySnapshot = structuredClone(inputPolicy);
  const draftSnapshot = structuredClone(inputDraft);

  reviewPolicyAndDraft(inputPolicy, inputDraft);

  assert.deepEqual(inputPolicy, policySnapshot);
  assert.deepEqual(inputDraft, draftSnapshot);
});

test("target-version mismatch stays visible instead of being upgraded", () => {
  const result = reviewPolicyAndDraft(
    policy({ targetVersion: "synthetic-kite-2026-11" }),
    draft(),
  );
  const item = result.findings.find(
    (entry) => entry.ruleId === RULE_IDS.policyTargetMismatch,
  );
  assert.equal(item?.constraintClass, "unknown_for_version");
});

test("rule identifiers are unique and follow the stable KASP format", () => {
  const values = Object.values(RULE_IDS);
  assert.equal(new Set(values).size, values.length);
  assert.ok(values.every((value) => /^KASP-[A-Z]+(?:-[A-Z]+)*-[0-9]{3}$/.test(value)));
});

test("coverage distinguishes compared fields from unmodeled D3 fields", () => {
  const result = reviewPolicyAndDraft(policy(), draft());
  assert.deepEqual(result.coverage.compared, [
    "budget.perCallLimit",
    "budget.totalLimit",
    "ttl.seconds",
    "paymentSource",
    "adapter.mappingStatus",
  ]);
  assert.ok(result.coverage.notModeled.includes("priceBuffer"));
  assert.ok(result.coverage.notModeled.includes("callCount"));
  assert.ok(result.coverage.notModeled.includes("rounding"));
});
