import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { findPackageRoot } from "../../src/paths.js";
import { reviewPolicyAndDraft } from "../../src/rules/review.js";
import {
  RULE_IDS,
  type CapabilityAssessment,
  type DraftInput,
  type PolicyInput,
  type ReviewDraft,
  type ReviewFinding,
  type ReviewOptions,
} from "../../src/rules/types.js";
import {
  REVIEW_RULE_SET_VERSION,
  ReviewOutputError,
  projectReviewOutput,
  serializeReviewJson,
  serializeReviewMarkdown,
  type KaspReviewReport,
  type ReviewOutput,
  type ReviewOutputOptions,
} from "../../src/review/output.js";
import {
  MAX_DISPLAY_TEXT,
  MAX_LIMITATION_TEXT,
  MAX_MARKDOWN_BYTES,
  sanitizePlainText,
} from "../../src/review/sanitize.js";
import { loadSchemaBundle, type SchemaBundle } from "../../src/schema.js";

interface ReviewFixtureInput {
  readonly policy: PolicyInput;
  readonly draft: DraftInput;
  readonly reviewOptions: ReviewOptions;
  readonly outputOptions: ReviewOutputOptions;
}

const packageRoot = findPackageRoot();
const reviewFixtureRoot = join(packageRoot, "fixtures", "review", "v1");
const inputFixture = join(reviewFixtureRoot, "synthetic-review.input.json");
const goldenJson = join(reviewFixtureRoot, "synthetic-review.report.json");
const goldenMarkdown = join(reviewFixtureRoot, "synthetic-review.report.md");

let schemaPromise: Promise<SchemaBundle> | undefined;

function schema(): Promise<SchemaBundle> {
  schemaPromise ??= loadSchemaBundle(packageRoot);
  return schemaPromise;
}

async function fixtureInput(): Promise<ReviewFixtureInput> {
  return JSON.parse(await readFile(inputFixture, "utf8")) as ReviewFixtureInput;
}

async function projectedFixture(): Promise<{
  readonly input: ReviewFixtureInput;
  readonly review: ReviewDraft;
  readonly output: ReviewOutput;
}> {
  const input = await fixtureInput();
  const review = reviewPolicyAndDraft(
    input.policy,
    input.draft,
    input.reviewOptions,
  );
  return {
    input,
    review,
    output: projectReviewOutput(review, input.outputOptions),
  };
}

function assertSafeOutputText(text: string): void {
  const withoutLayout = text.replace(/\n/gu, "");
  assert.doesNotMatch(withoutLayout, /[\u001B\u009B]/u);
  assert.doesNotMatch(withoutLayout, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  assert.doesNotMatch(text, /(?:https?|ftp|file):\/\/|www\./iu);
  assert.doesNotMatch(text, /(?:[A-Za-z]:[\\/]|\\\\[^\s\\]+\\|\/(?:Users|home|root|tmp|var|etc|opt|mnt|proc|sys|dev|srv|data|app|workspace|private|Volumes)\/)/u);
  assert.doesNotMatch(text, /\bBearer\s+/iu);
  assert.doesNotMatch(text, /<script\b|<\/script>/iu);
  assert.doesNotMatch(text, /\]\(/u);
}

test("synthetic golden JSON and Markdown are byte-stable and schema-valid", async () => {
  const { output } = await projectedFixture();
  const expectedJson = await readFile(goldenJson, "utf8");
  const expectedMarkdown = await readFile(goldenMarkdown, "utf8");

  assert.equal(serializeReviewJson(output), expectedJson);
  assert.equal(serializeReviewMarkdown(output), expectedMarkdown);
  assert.equal(output.markdown, expectedMarkdown);

  const report = JSON.parse(expectedJson) as KaspReviewReport;
  const validation = (await schema()).validate(report);
  assert.equal(
    validation.valid,
    true,
    JSON.stringify(validation.issues, null, 2),
  );
  assert.equal(report.schemaVersion, "kasp.review.v1");
  assert.equal(report.kind, "review_report");
  assert.equal(report.dataOrigin, "synthetic");
  assert.equal(report.generatedAt, "2026-12-21T00:00:00Z");
  assert.equal(report.projectVersion, "0.1.0");

  const second = await projectedFixture();
  assert.equal(serializeReviewJson(second.output), expectedJson);
  assert.equal(serializeReviewMarkdown(second.output), expectedMarkdown);
  assert.equal(
    JSON.stringify(second.output),
    JSON.stringify(output),
  );
});

test("projection sorts arrays canonically and does not mutate inputs", async () => {
  const { input, review, output } = await projectedFixture();
  const freshReview = reviewPolicyAndDraft(
    input.policy,
    input.draft,
    input.reviewOptions,
  );
  const reviewSnapshot = structuredClone(review);
  const freshReviewSnapshot = structuredClone(freshReview);
  const optionsSnapshot = structuredClone(input.outputOptions);
  projectReviewOutput(freshReview, input.outputOptions);

  const reversed: ReviewDraft = {
    ...review,
    findings: [...review.findings].reverse(),
    limitations: [...review.limitations].reverse(),
    coverage: {
      compared: [...review.coverage.compared].reverse(),
      notModeled: [...review.coverage.notModeled].reverse(),
    },
    capabilityMatrix: {
      ...review.capabilityMatrix,
      entries: [...review.capabilityMatrix.entries].reverse(),
    },
    paymentSourceAnalysis: {
      ...review.paymentSourceAnalysis,
      policy: {
        ...review.paymentSourceAnalysis.policy,
        allowed: [...review.paymentSourceAnalysis.policy.allowed].reverse(),
        disallowed: [...review.paymentSourceAnalysis.policy.disallowed].reverse(),
      },
      externalConditions: [
        ...review.paymentSourceAnalysis.externalConditions,
      ].reverse(),
    },
  };
  const reversedOutput = projectReviewOutput(reversed, input.outputOptions);

  assert.equal(serializeReviewJson(output), serializeReviewJson(reversedOutput));
  assert.equal(
    serializeReviewMarkdown(output),
    serializeReviewMarkdown(reversedOutput),
  );
  assert.deepEqual(review, reviewSnapshot);
  assert.deepEqual(freshReview, freshReviewSnapshot);
  assert.deepEqual(input.outputOptions, optionsSnapshot);
  assert.equal(Object.isFrozen(output), true);
  assert.equal(Object.isFrozen(output.report), true);
  assert.equal(Object.isFrozen(output.report.findings), true);
  assert.equal(typeof output.markdown, "string");

  const report = output.report;
  const sorted = (values: readonly string[]): string[] => [...values].sort();
  assert.deepEqual(
    report.findings.map((finding) => finding.ruleId),
    sorted(report.findings.map((finding) => finding.ruleId)),
  );
  assert.deepEqual(
    report.constraints.map((constraint) => constraint.constraintId),
    sorted(report.constraints.map((constraint) => constraint.constraintId)),
  );
  assert.deepEqual(
    output.capabilities.map((capability) => capability.constraintId),
    sorted(output.capabilities.map((capability) => capability.constraintId)),
  );
  assert.deepEqual(output.coverage.compared, sorted(output.coverage.compared));
  assert.deepEqual(output.coverage.notModeled, sorted(output.coverage.notModeled));
  assert.deepEqual(
    output.paymentSource.allowed,
    sorted(output.paymentSource.allowed),
  );
  assert.deepEqual(
    output.paymentSource.disallowed,
    sorted(output.paymentSource.disallowed),
  );
  assert.deepEqual(report.limitations, sorted(report.limitations));
  assert.equal(new Set(report.limitations).size, report.limitations.length);
  assert.equal(output.ruleSetVersion, REVIEW_RULE_SET_VERSION);
});

test("requires an explicit valid UTC asOf and fixed dataOrigin values", async () => {
  const { review } = await projectedFixture();
  const invalidAsOf = [
    "",
    "2026-12-21",
    "2026-12-21T00:00:00+00:00",
    "2026-12-21t00:00:00z",
    "2026-02-30T00:00:00Z",
    "2025-02-29T00:00:00Z",
    "2026-12-21T24:00:00Z",
    "2026-12-21T00:00:60Z",
    "https://evil.example/private?token=secret",
  ];

  for (const asOf of invalidAsOf) {
    assert.throws(
      () => projectReviewOutput(review, { asOf }),
      (error: unknown) => {
        assert.ok(error instanceof ReviewOutputError);
        assert.equal(error.code, "AS_OF_INVALID");
        if (asOf.length > 0) {
          assert.equal(error.message.includes(asOf), false);
        }
        return true;
      },
    );
  }

  assert.throws(
    () =>
      projectReviewOutput(review, {
        asOf: "2026-12-21T00:00:00Z",
        dataOrigin: "private_credential" as NonNullable<
          ReviewOutputOptions["dataOrigin"]
        >,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ReviewOutputError);
      assert.equal(error.code, "DATA_ORIGIN_INVALID");
      assert.equal(error.message.includes("private_credential"), false);
      return true;
    },
  );

  const leap = projectReviewOutput(review, {
    asOf: "2024-02-29T23:59:59.123Z",
    dataOrigin: "public_source",
  });
  assert.equal(leap.asOf, "2024-02-29T23:59:59.123Z");
  assert.equal(leap.report.generatedAt, leap.asOf);
  assert.equal(leap.report.dataOrigin, "public_source");

  const derived = projectReviewOutput(review, {
    asOf: "2026-12-21T00:00:00Z",
  });
  assert.equal(derived.report.dataOrigin, "derived");
});

test("review is distinct from an imported draft and produces no authorization", async () => {
  const { output } = await projectedFixture();
  assert.equal(output.baselineStatus, "unapproved_draft_not_approval_baseline");
  assert.equal(output.importedDraft, true);
  assert.equal(output.reviewIsApproval, false);
  assert.equal(output.authorizesPayment, false);
  assert.equal(output.generatesShellCommands, false);
  assert.match(
    output.report.policyAssessment.note,
    /baseline unapproved_draft_not_approval_baseline/u,
  );
  assert.match(output.report.policyAssessment.note, /not an approval/u);
  assert.ok(
    output.report.limitations.some(
      (entry) =>
        entry.includes("unapproved_draft_not_approval_baseline") &&
        entry.includes("imported draft is not an approval"),
    ),
  );
  assert.ok(
    output.markdown.includes(
      "Baseline: unapproved\\_draft\\_not\\_approval\\_baseline (imported draft, not an approval)",
    ),
  );
  assert.ok(
    output.markdown.includes(
      "Authorization: not granted; no approval parameters, payment execution, or shell commands are produced.",
    ),
  );

  const report = JSON.parse(serializeReviewJson(output)) as KaspReviewReport;
  assert.equal(report.policyAssessment.contentParsed, true);
  assert.equal(report.outcome, output.outcome);
  assert.equal(report.targetVersion, output.targetVersion);
  let cursor = 0;
  for (const finding of report.findings) {
    const marker = finding.ruleId.replaceAll("-", "\\-");
    const position = output.markdown.indexOf(marker, cursor);
    assert.ok(position >= cursor, `missing finding marker ${marker}`);
    cursor = position + marker.length;
  }
  assert.equal(output.policyTrustStatus, report.policyAssessment.trustStatus);
  assert.ok(output.markdown.includes(REVIEW_RULE_SET_VERSION.replaceAll(".", "\\.").replaceAll("-", "\\-")));
});

test("unverified policy and indeterminate comparisons stay schema-valid and conservative", async () => {
  const { input, review } = await projectedFixture();
  const unverified = reviewPolicyAndDraft(
    { ...input.policy, trustStatus: "unverified" },
    input.draft,
    input.reviewOptions,
  );
  assert.equal(unverified.budgetComparison, "within_declared_limits");
  const projectedUnverified = projectReviewOutput(
    unverified,
    input.outputOptions,
  );
  assert.equal(projectedUnverified.budgetComparison, "within_declared_limits");
  assert.equal(projectedUnverified.report.budgetComparison, "not_evaluated");
  assert.equal(
    projectedUnverified.report.outcome,
    "completed_with_unverified_policy",
  );
  const unverifiedJson = serializeReviewJson(projectedUnverified);
  const unverifiedMarkdown = serializeReviewMarkdown(projectedUnverified);
  assert.equal(unverifiedJson.includes("within_declared_limits"), false);
  assert.equal(
    unverifiedMarkdown.includes("within\\_declared\\_limits"),
    false,
  );
  assert.match(unverifiedJson, /"budgetComparison": "not_evaluated"/u);
  assert.match(unverifiedJson, /budget comparison: not_evaluated/u);
  assert.ok(
    unverifiedMarkdown.includes("- Budget comparison: not\\_evaluated"),
  );
  assert.ok(
    projectedUnverified.report.limitations.some(
      (entry) =>
        entry.includes("Overall status:") &&
        entry.includes("budget comparison: not_evaluated"),
    ),
  );
  assert.ok(
    projectedUnverified.report.limitations.some((entry) =>
      entry.includes("reports budgetComparison as not_evaluated"),
    ),
  );
  assert.equal(
    (await schema()).validate(projectedUnverified.report).valid,
    true,
  );

  const indeterminate: ReviewDraft = {
    ...review,
    budgetComparison: "indeterminate",
  };
  const projectedIndeterminate = projectReviewOutput(
    indeterminate,
    input.outputOptions,
  );
  assert.equal(projectedIndeterminate.budgetComparison, "indeterminate");
  assert.equal(projectedIndeterminate.report.budgetComparison, "not_evaluated");
  const indeterminateJson = serializeReviewJson(projectedIndeterminate);
  const indeterminateMarkdown = serializeReviewMarkdown(projectedIndeterminate);
  assert.equal(
    indeterminateJson.includes("budget comparison: indeterminate"),
    false,
  );
  assert.equal(
    indeterminateMarkdown.includes("budget comparison: indeterminate"),
    false,
  );
  assert.match(indeterminateJson, /"budgetComparison": "not_evaluated"/u);
  assert.ok(
    indeterminateMarkdown.includes("- Budget comparison: not\\_evaluated"),
  );
  assert.ok(
    projectedIndeterminate.report.limitations.some((entry) =>
      entry.includes("Budget comparison was indeterminate"),
    ),
  );
  assert.equal(
    (await schema()).validate(projectedIndeterminate.report).valid,
    true,
  );
});

test("malicious display text is redacted or escaped and never echoed raw", async () => {
  const { input, review } = await projectedFixture();
  const evil =
    " \u001B[31m\u202E https://evil.example/path?token=1 " +
    "C:\\Users\\alice\\secret.txt /home/alice/.env " +
    "/custom/MARKER.txt D:/custom/WINMARKER.txt " +
    "\\\\fileserver\\share\\UNCMARKER.txt " +
    "Authorization: Bearer abc.def.ghi " +
    "<script>alert(1)</script> [click](https://evil.example) " +
    "A".repeat(4096);
  const baseFinding = review.findings[0];
  assert.ok(baseFinding !== undefined);
  const maliciousFinding: ReviewFinding = {
    ...baseFinding,
    ruleId: RULE_IDS.totalBelowPolicy,
    message: evil,
    expectedSource: {
      sourceId: evil,
      evidencePath: `/budgetLimits/${"a".repeat(1024)}`,
    },
    actualSource: {
      sourceId: evil,
      evidencePath: "/home/alice/.env",
    },
  };
  const baseCapability = review.capabilityMatrix.entries[0];
  assert.ok(baseCapability !== undefined);
  const maliciousCapability: CapabilityAssessment = {
    ...baseCapability,
    reason: evil,
    sourceRef: {
      sourceId: evil,
      locator: `/capabilityMatrix/${"b".repeat(1024)}`,
    },
  };
  const baseCondition = review.paymentSourceAnalysis.externalConditions[0];
  assert.ok(baseCondition !== undefined);
  const maliciousReview: ReviewDraft = {
    ...review,
    policyId: evil,
    targetVersion: `synthetic\u001B[31m-${"x".repeat(1024)}`,
    coverage: { compared: [evil], notModeled: [evil] },
    findings: [maliciousFinding],
    limitations: [evil],
    capabilityMatrix: {
      ...review.capabilityMatrix,
      entries: [maliciousCapability],
    },
    paymentSourceAnalysis: {
      ...review.paymentSourceAnalysis,
      externalConditions: [{ ...baseCondition, message: evil }],
    },
  };
  const output = projectReviewOutput(maliciousReview, input.outputOptions);
  const json = serializeReviewJson(output);
  const markdown = serializeReviewMarkdown(output);

  assertSafeOutputText(json);
  assertSafeOutputText(markdown);
  assert.doesNotMatch(
    json + markdown,
    /Authorization\s*:\s*(?:Bearer|Basic|Token)/iu,
  );
  assert.doesNotMatch(json + markdown, /evil\.example|abc\.def\.ghi|alice|alert\(1\)/u);
  assert.doesNotMatch(
    json + markdown,
    /MARKER|fileserver|custom\/MARKER|D:\//u,
  );
  assert.match(json + markdown, /redacted-url/u);
  assert.match(json + markdown, /redacted-path/u);
  assert.match(json + markdown, /redacted-credential/u);
  assert.match(json + markdown, /redacted-html/u);
  assert.ok(Buffer.byteLength(markdown, "utf8") <= MAX_MARKDOWN_BYTES);

  const report = JSON.parse(json) as KaspReviewReport;
  assert.equal((await schema()).validate(report).valid, true);
  assert.ok(Array.from(output.policyId).length <= 128);
  assert.ok(report.findings.every((entry) => Array.from(entry.message).length <= MAX_DISPLAY_TEXT));
  assert.ok(
    report.findings.every(
      (entry) =>
        entry.expectedSource.evidencePath.startsWith("/") &&
        /^\/[^\s]*$/u.test(entry.expectedSource.evidencePath) &&
        Array.from(entry.expectedSource.evidencePath).length <= 256,
    ),
  );
  assert.ok(
    report.limitations.every(
      (entry) => Array.from(entry).length <= MAX_LIMITATION_TEXT,
    ),
  );
});

test("general POSIX/Windows/UNC paths are redacted while controlled JSON pointers remain explicit", async () => {
  const { input, review, output } = await projectedFixture();
  const baseFinding = review.findings[0];
  const baseCapability = review.capabilityMatrix.entries[0];
  assert.ok(baseFinding !== undefined);
  assert.ok(baseCapability !== undefined);

  const normalReport = JSON.parse(serializeReviewJson(output)) as KaspReviewReport;
  assert.ok(
    normalReport.findings.some(
      (entry) =>
        entry.expectedSource.evidencePath === "/budgetLimits/totalLimit" &&
        entry.actualSource.evidencePath === "/proposedTerms/totalLimit",
    ),
  );
  assert.ok(
    normalReport.constraints.some(
      (entry) =>
        entry.evidenceSource.evidencePath === "/capabilityMatrix/assetAllowlist",
    ),
  );
  assert.ok(output.markdown.includes("/budgetLimits/totalLimit"));
  assert.ok(output.markdown.includes("/proposedTerms/totalLimit"));

  const injectedPath = "/custom/MARKER.txt";
  const injectedReview: ReviewDraft = {
    ...review,
    findings: [
      {
        ...baseFinding,
        message: `reason ${injectedPath} /ROOTMARK.txt /资料/LOCALMARK.txt C:/Users/alice/WINMARKER.txt \\\\fileserver\\share\\UNCMARKER.txt`,
        expectedSource: {
          ...baseFinding.expectedSource,
          evidencePath: injectedPath,
        },
      },
    ],
    capabilityMatrix: {
      ...review.capabilityMatrix,
      entries: [
        {
          ...baseCapability,
          reason: `reason ${injectedPath} D:/custom/WINMARKER.txt \\\\fileserver\\share\\UNCMARKER.txt`,
        },
      ],
    },
  };
  const injected = projectReviewOutput(injectedReview, input.outputOptions);
  const json = serializeReviewJson(injected);
  const markdown = serializeReviewMarkdown(injected);

  assert.doesNotMatch(
    json + markdown,
    /MARKER|ROOTMARK|LOCALMARK|fileserver|alice|custom\//u,
  );
  assert.match(json + markdown, /redacted-path/u);
  assert.equal(injected.report.findings[0]?.expectedSource.evidencePath, "/unknown");
  assert.ok(injected.markdown.includes("- Expected: policy /unknown"));
  assert.equal((await schema()).validate(injected.report).valid, true);
});

test("explicit capability evidence is converted to fixed unverified text and controlled pointers", async () => {
  const { input } = await projectedFixture();
  const explicitReview = reviewPolicyAndDraft(input.policy, input.draft, {
    ...input.reviewOptions,
    capabilityEvidence: [
      {
        constraintId: "endpointScope",
        targetVersion: input.draft.targetVersion,
        constraintClass: "enforced",
        reason: "external /ROOTMARK.txt /资料/LOCALMARK.txt",
        sourceRef: {
          sourceId: "external-source/PRIVATE_MARKER.txt",
          locator: "/policy/PRIVATE_MARKER.txt",
        },
      },
    ],
  });
  const output = projectReviewOutput(explicitReview, input.outputOptions);
  const json = serializeReviewJson(output);
  const markdown = serializeReviewMarkdown(output);

  assert.doesNotMatch(
    json + markdown,
    /ROOTMARK|LOCALMARK|PRIVATE_MARKER|external-source/u,
  );
  assert.match(json, /not runtime verified/u);
  assert.match(markdown, /not runtime verified/u);
  assert.match(
    json,
    /External capability declarations are not runtime verified/u,
  );
  assert.match(
    markdown,
    /External capability declarations are not runtime verified/u,
  );

  const capability = output.capabilities.find(
    (entry) => entry.constraintId === "endpointScope",
  );
  assert.equal(
    capability?.assessmentBasis,
    "explicit_input_not_runtime_verified",
  );
  assert.equal(
    capability?.reason,
    "External capability declaration; not runtime verified by KASP.",
  );
  assert.equal(capability?.sourceId, "external-capability-evidence");
  assert.equal(capability?.evidencePath, "/capabilityMatrix/endpointScope");

  const constraint = output.report.constraints.find(
    (entry) => entry.constraintId === "endpointScope",
  );
  assert.equal(
    constraint?.evidenceSource.sourceId,
    "external-capability-evidence",
  );
  assert.equal(
    constraint?.evidenceSource.evidencePath,
    "/capabilityMatrix/endpointScope",
  );

  const finding = output.report.findings.find(
    (entry) => entry.ruleId === RULE_IDS.capabilityEnforced,
  );
  assert.equal(
    finding?.message,
    "External capability declaration; not runtime verified by KASP.",
  );
  assert.equal(
    finding?.expectedSource.sourceId,
    "external-capability-evidence",
  );
  assert.equal(
    finding?.actualSource.sourceId,
    "external-capability-evidence",
  );
  assert.equal(finding?.expectedSource.evidencePath, "/unknown");
  assert.equal(finding?.actualSource.evidencePath, "/unknown");
  assert.ok(
    output.report.limitations.some((entry) =>
      entry.includes(
        "External capability declarations are not runtime verified",
      ),
    ),
  );
  assert.equal((await schema()).validate(output.report).valid, true);
});

test("truncated findings preserve errors and report the omitted count", async () => {
  const { input, review } = await projectedFixture();
  const baseFinding = review.findings[0];
  assert.ok(baseFinding !== undefined);
  const infoFindings: ReviewFinding[] = Array.from(
    { length: 80 },
    (_, index) => ({
      ...baseFinding,
      ruleId: RULE_IDS.perCallBelowPolicy,
      severity: "info",
      expectedSource: {
        sourceId: "policy",
        evidencePath: "/budgetLimits/perCallLimit",
      },
      actualSource: {
        sourceId: "draft",
        evidencePath: "/proposedTerms/perCallLimit",
      },
      message: `info finding ${String(index).padStart(3, "0")}`,
    }),
  );
  const errorFinding: ReviewFinding = {
    ...baseFinding,
    ruleId: RULE_IDS.ttlExceeded,
    severity: "error",
    constraintClass: "local_only",
    expectedSource: {
      sourceId: "policy",
      evidencePath: "/ttlLimitSeconds",
    },
    actualSource: {
      sourceId: "draft",
      evidencePath: "/proposedTerms/ttlSeconds",
    },
    message: "unique-error-kept",
  };
  const truncatedReview: ReviewDraft = {
    ...review,
    findings: [...infoFindings, errorFinding],
  };
  const output = projectReviewOutput(truncatedReview, input.outputOptions);
  const report = output.report;
  const json = serializeReviewJson(output);
  const markdown = serializeReviewMarkdown(output);
  const truncationNote =
    "Findings were truncated: 17 omitted; errors are preserved first.";

  assert.equal(report.findings.length, 64);
  assert.equal(report.findings[0]?.severity, "error");
  assert.ok(
    report.findings.some(
      (finding) =>
        finding.ruleId === RULE_IDS.ttlExceeded &&
        finding.message === "unique-error-kept",
    ),
  );
  assert.ok(report.limitations.includes(truncationNote));
  assert.ok(json.includes(truncationNote));
  assert.ok(
    markdown.includes(
      "Findings were truncated: 17 omitted; errors are preserved first\\.",
    ),
  );
  assert.equal((await schema()).validate(report).valid, true);
});

test("joint findings and Markdown byte bounds keep the omitted count visible", async () => {
  const { input, review } = await projectedFixture();
  const baseFinding = review.findings[0];
  assert.ok(baseFinding !== undefined);
  const wideMessage = "😀".repeat(512);
  const infoFindings: ReviewFinding[] = Array.from(
    { length: 80 },
    () => ({
      ...baseFinding,
      ruleId: RULE_IDS.perCallBelowPolicy,
      severity: "info",
      expectedSource: {
        sourceId: "policy",
        evidencePath: "/budgetLimits/perCallLimit",
      },
      actualSource: {
        sourceId: "draft",
        evidencePath: "/proposedTerms/perCallLimit",
      },
      message: wideMessage,
    }),
  );
  const errorFinding: ReviewFinding = {
    ...baseFinding,
    ruleId: RULE_IDS.ttlExceeded,
    severity: "error",
    constraintClass: "local_only",
    expectedSource: {
      sourceId: "policy",
      evidencePath: "/ttlLimitSeconds",
    },
    actualSource: {
      sourceId: "draft",
      evidencePath: "/proposedTerms/ttlSeconds",
    },
    message: "unique-error-kept",
  };
  const output = projectReviewOutput(
    { ...review, findings: [...infoFindings, errorFinding] },
    input.outputOptions,
  );
  const report = output.report;
  const json = serializeReviewJson(output);
  const markdown = serializeReviewMarkdown(output);
  const truncationNote =
    "Findings were truncated: 17 omitted; errors are preserved first.";

  assert.equal(output.findingsOmitted, 17);
  assert.equal(report.findings.length, 64);
  assert.equal(report.findings[0]?.severity, "error");
  assert.ok(
    report.findings.some((finding) => finding.message === "unique-error-kept"),
  );
  assert.ok(report.limitations.includes(truncationNote));
  assert.ok(json.includes(truncationNote));
  assert.ok(markdown.includes("Findings omitted by projection: 17"));
  assert.ok(markdown.includes("unique\\-error\\-kept"));
  assert.ok(
    markdown.includes(
      "[Report truncated to the KASP Markdown length limit.]",
    ),
  );
  assert.ok(Buffer.byteLength(markdown, "utf8") <= MAX_MARKDOWN_BYTES);
  assert.equal((await schema()).validate(report).valid, true);
});

test("length limits and deterministic truncation bound every array and field", async () => {
  const { input, review } = await projectedFixture();
  const baseFinding = review.findings[0];
  const baseCapability = review.capabilityMatrix.entries[0];
  const baseCondition = review.paymentSourceAnalysis.externalConditions[0];
  assert.ok(baseFinding !== undefined);
  assert.ok(baseCapability !== undefined);
  assert.ok(baseCondition !== undefined);

  const findings: ReviewFinding[] = Array.from({ length: 100 }, () => ({
    ...baseFinding,
    expectedSource: {
      sourceId: "policy",
      evidencePath: `/budgetLimits/${"a".repeat(400)}`,
    },
    actualSource: {
      sourceId: "draft",
      evidencePath: `/proposedTerms/${"b".repeat(400)}`,
    },
    message: "*".repeat(4096),
  }));
  const capabilities: CapabilityAssessment[] = Array.from(
    { length: 80 },
    () => ({
      ...baseCapability,
      reason: "*".repeat(4096),
    }),
  );
  const excessive: ReviewDraft = {
    ...review,
    findings,
    limitations: Array.from(
      { length: 80 },
      (_, index) => `limit-${index}-` + "*".repeat(1024),
    ),
    coverage: {
      compared: Array.from(
        { length: 100 },
        (_, index) => `coverage-${index}-` + "x".repeat(256),
      ),
      notModeled: Array.from(
        { length: 100 },
        (_, index) => `gap-${index}-` + "y".repeat(256),
      ),
    },
    capabilityMatrix: {
      ...review.capabilityMatrix,
      entries: capabilities,
    },
    paymentSourceAnalysis: {
      ...review.paymentSourceAnalysis,
      externalConditions: Array.from({ length: 50 }, () => ({
        ...baseCondition,
        message: "*".repeat(2048),
      })),
    },
  };
  const output = projectReviewOutput(excessive, input.outputOptions);
  const report = output.report;
  assert.equal(report.findings.length, 64);
  assert.equal(report.constraints.length, 64);
  assert.equal(output.capabilities.length, 64);
  assert.ok(report.limitations.length <= 32);
  assert.equal(new Set(report.limitations).size, report.limitations.length);
  assert.ok(output.coverage.compared.length <= 64);
  assert.ok(output.coverage.notModeled.length <= 64);
  assert.ok(output.paymentSource.externalConditions.length <= 32);
  assert.ok(
    report.findings.every(
      (finding) =>
        Array.from(finding.message).length <= MAX_DISPLAY_TEXT &&
        Array.from(finding.expectedSource.evidencePath).length <= 256 &&
        Array.from(finding.actualSource.evidencePath).length <= 256,
    ),
  );
  assert.ok(
    report.limitations.every(
      (entry) => Array.from(entry).length <= MAX_LIMITATION_TEXT,
    ),
  );
  assert.ok(Buffer.byteLength(output.markdown, "utf8") <= MAX_MARKDOWN_BYTES);
  assert.match(
    output.markdown,
    /Report truncated to the KASP Markdown length limit\./u,
  );
  assert.equal((await schema()).validate(report).valid, true);
  assert.equal(
    Array.from(sanitizePlainText("x".repeat(10000), 64)).length,
    64,
  );
  assert.equal(sanitizePlainText("x".repeat(10000), 2), "xx");
});

test("review projection has no network, clock, randomness, shell, or credential path", async () => {
  const sourceDir = join(packageRoot, "src", "review");
  const sourceFiles = (await readdir(sourceDir)).filter((file) =>
    file.endsWith(".ts"),
  );
  assert.ok(sourceFiles.length >= 3);
  for (const file of sourceFiles) {
    const source = await readFile(join(sourceDir, file), "utf8");
    assert.doesNotMatch(
      source,
      /node:(?:child_process|http|https|net|tls|dns)|from\s+["'](?:node:)?(?:child_process|http|https|net|tls|dns)["']/u,
      `${file} imports a forbidden network or process module`,
    );
    assert.doesNotMatch(
      source,
      /\b(?:fetch\s*\(|XMLHttpRequest|WebSocket|spawn\s*\(|execFile\s*\(|execSync|execFileSync|child_process)\b/u,
      `${file} references process execution or network APIs`,
    );
    assert.doesNotMatch(
      source,
      /\b(?:Date\.now|new Date|Math\.random|randomUUID|performance\.now)\b/u,
      `${file} reads the clock or creates random identifiers`,
    );
    assert.doesNotMatch(
      source,
      /(?:\.env\b|\.kite-passport\b|\bkpass\b|\bksearch\b|process\.env|process\.argv)/u,
      `${file} references credentials, external commands, or ambient process input`,
    );
  }
  assert.ok(sourceFiles.includes("output.ts"));
  assert.ok(sourceFiles.includes("markdown.ts"));
  assert.ok(sourceFiles.includes("sanitize.ts"));
});
