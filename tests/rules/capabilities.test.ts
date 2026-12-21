import assert from "node:assert/strict";
import test from "node:test";

import { constrainMatrix } from "../../src/rules/capabilities.js";
import {
  CAPABILITY_CONSTRAINT_IDS,
  RULE_IDS,
  type CapabilityEvidence,
} from "../../src/rules/types.js";
import { reviewPolicyAndDraft } from "../../src/rules/review.js";

const target = "synthetic-kite-2026-12";

function evidence(
  constraintId: CapabilityEvidence["constraintId"],
  constraintClass: CapabilityEvidence["constraintClass"],
): CapabilityEvidence {
  return {
    constraintId,
    targetVersion: target,
    constraintClass,
    reason: `Explicit input classifies ${constraintId} as ${constraintClass}.`,
    sourceRef: {
      sourceId: "synthetic-version-note",
      locator: `synthetic:${constraintId}`,
    },
  };
}

test("the default matrix contains every D4 constraint in stable order", () => {
  const matrix = constrainMatrix(target);
  assert.deepEqual(
    matrix.entries.map((entry) => entry.constraintId),
    [...CAPABILITY_CONSTRAINT_IDS],
  );
  assert.ok(matrix.entries.length >= 9);
  assert.ok(matrix.entries.every((entry) => entry.kaspCanBlock === false));
});

test("without target-specific evidence every capability is unknown", () => {
  const matrix = constrainMatrix(target);
  assert.ok(
    matrix.entries.every(
      (entry) => entry.constraintClass === "unknown_for_version",
    ),
  );
  assert.ok(
    matrix.entries.every(
      (entry) => entry.ruleId === RULE_IDS.capabilityUnknownForVersion,
    ),
  );
});

test("endpoint scope and asset/protocol restrictions stay unknown by default", () => {
  const matrix = constrainMatrix(target);
  for (const constraintId of [
    "endpointScope",
    "assetAllowlist",
    "protocolField",
  ] as const) {
    const entry = matrix.entries.find(
      (candidate) => candidate.constraintId === constraintId,
    );
    assert.equal(entry?.constraintClass, "unknown_for_version");
    assert.equal(entry?.assessmentBasis, "conservative_default");
    assert.match(entry?.reason ?? "", /unknown|no generic|not established/i);
  }
});

test("task summary is recorded context, never an enforced intent", () => {
  const matrix = constrainMatrix(target, [
    evidence("taskSummary", "recorded_only"),
  ]);
  const taskSummary = matrix.entries.find(
    (entry) => entry.constraintId === "taskSummary",
  );
  assert.equal(taskSummary?.constraintClass, "recorded_only");
  assert.equal(taskSummary?.ruleId, RULE_IDS.capabilityRecordedOnly);
  assert.notEqual(taskSummary?.constraintClass, "enforced");
});

test("the four constraint classes can be represented without changing ordering", () => {
  const matrix = constrainMatrix(target, [
    evidence("budget.perCallLimit", "enforced"),
    evidence("taskSummary", "recorded_only"),
    evidence("routingCost", "local_only"),
    evidence("endpointScope", "unknown_for_version"),
  ]);
  const byId = new Map(
    matrix.entries.map((entry) => [entry.constraintId, entry]),
  );
  assert.equal(byId.get("budget.perCallLimit")?.constraintClass, "enforced");
  assert.equal(byId.get("taskSummary")?.constraintClass, "recorded_only");
  assert.equal(byId.get("routingCost")?.constraintClass, "local_only");
  assert.equal(byId.get("endpointScope")?.constraintClass, "unknown_for_version");
  assert.deepEqual(
    matrix.entries.map((entry) => entry.constraintId),
    [...CAPABILITY_CONSTRAINT_IDS],
  );
});

test("task summary cannot be asserted as an enforced constraint", () => {
  assert.throws(
    () => constrainMatrix(target, [evidence("taskSummary", "enforced")]),
    /cannot be classified as enforced/,
  );
});

test("evidence for another target version is rejected", () => {
  assert.throws(
    () =>
      constrainMatrix(target, [
        {
          ...evidence("budget.perCallLimit", "enforced"),
          targetVersion: "synthetic-kite-2026-11",
        },
      ]),
    /does not match/,
  );
});

test("evidence without a known target version is rejected", () => {
  assert.throws(
    () => constrainMatrix(undefined, [evidence("ttl.seconds", "enforced")]),
    /requires a known targetVersion/,
  );
  assert.equal(
    constrainMatrix(undefined).entries.every(
      (entry) => entry.constraintClass === "unknown_for_version",
    ),
    true,
  );
});

test("conflicting evidence is rejected instead of choosing one claim", () => {
  assert.throws(
    () =>
      constrainMatrix(target, [
        evidence("endpointScope", "local_only"),
        evidence("endpointScope", "unknown_for_version"),
      ]),
    /conflicts/,
  );
});

test("matrix output is deterministic and does not mutate evidence", () => {
  const input = [evidence("routingCost", "local_only")];
  const snapshot = structuredClone(input);
  const first = constrainMatrix(target, input);
  const second = constrainMatrix(target, input);
  assert.deepEqual(first, second);
  assert.deepEqual(input, snapshot);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test("the matrix is JSON-serializable without runtime-specific values", () => {
  const matrix = constrainMatrix(target);
  const serialized = JSON.stringify(matrix);
  assert.deepEqual(JSON.parse(serialized), matrix);
  assert.doesNotMatch(serialized, /Date\(|undefined|BigInt/);
});

test("review attaches the matrix and downgrades unverified mapping and versions", () => {
  const inputPolicy = {
    policyId: "synthetic-policy-matrix-001",
    targetVersion: target,
    trustStatus: "trusted_copy_present" as const,
    budgetLimits: {
      currency: "USDC",
      perCallLimit: "0.25",
      totalLimit: "2.00",
    },
    ttlLimitSeconds: 3600,
    paymentSourcePolicy: {
      preferred: "separate_session" as const,
      disallowed: ["allowance" as const],
    },
  };
  const inputDraft = {
    sourceType: "unapproved_draft" as const,
    baselineEligible: false as const,
    targetVersion: target,
    adapter: {
      adapterVersion: "0.1.0",
      sourceDocumentVersion: "kasp.draft.v1",
      mappingStatus: "assumed" as const,
    },
    proposedTerms: {
      currency: "USDC",
      perCallLimit: "0.25",
      totalLimit: "2.00",
      ttlSeconds: 3600,
      paymentSource: "separate_session" as const,
    },
  };
  const result = reviewPolicyAndDraft(inputPolicy, inputDraft, {
    capabilityEvidence: [evidence("endpointScope", "enforced")],
    paymentSourceEvidence: [
      {
        reportedSource: "separate_session",
        observedAt: "2026-12-20T00:00:00Z",
        sourceRef: {
          sourceId: "synthetic-source-observation",
          evidencePath: "/reportedSource",
        },
      },
    ],
  });
  assert.equal(result.capabilityMatrix.entries.length, 9);
  assert.equal(
    result.capabilityMatrix.entries.find(
      (entry) => entry.constraintId === "endpointScope",
    )?.constraintClass,
    "enforced",
  );
  assert.ok(
    result.findings.some(
      (item) => item.ruleId === RULE_IDS.draftMappingAssumed,
    ),
  );
  assert.equal(result.overallStatus, "indeterminate");
});
