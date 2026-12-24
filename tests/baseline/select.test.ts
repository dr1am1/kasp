import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import {
  BASELINE_EXIT_CODES,
  BASELINE_EXIT_CODE_NAMES,
  BASELINE_RESERVED_EXIT_CODES,
} from "../../src/baseline/types.js";
import {
  baselineExitCode,
  compareBaselineTerms,
  selectApprovalBaseline,
} from "../../src/baseline/select.js";
import { findPackageRoot } from "../../src/paths.js";
import { loadSchemaBundle, type SchemaBundle } from "../../src/schema.js";

const packageRoot = findPackageRoot();
const TARGET = "synthetic-kite-2026-12";
const AS_OF = "2026-12-17T01:05:00Z";

let schemaPromise: Promise<SchemaBundle> | undefined;

function schema(): Promise<SchemaBundle> {
  schemaPromise ??= loadSchemaBundle(packageRoot);
  return schemaPromise;
}

async function fixture(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(
    await readFile(join(packageRoot, "fixtures", "v1", path), "utf8"),
  ) as Record<string, unknown>;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

interface EvaluationOverrides {
  readonly official?: unknown;
  readonly claim?: unknown;
  readonly draft?: unknown;
  readonly asOf?: string;
  readonly expectedTargetVersion?: string;
}

async function evaluate(
  overrides: EvaluationOverrides = {},
): Promise<ReturnType<typeof selectApprovalBaseline>> {
  return selectApprovalBaseline({
    asOf: overrides.asOf ?? AS_OF,
    expectedTargetVersion: overrides.expectedTargetVersion ?? TARGET,
    ...(overrides.official === undefined ? {} : { official: overrides.official }),
    ...(overrides.claim === undefined ? {} : { claim: overrides.claim }),
    ...(overrides.draft === undefined ? {} : { draft: overrides.draft }),
    schema: await schema(),
  });
}

function hasReason(
  decision: ReturnType<typeof selectApprovalBaseline>,
  code: string,
): boolean {
  return decision.reasons.some((item) => item.code === code);
}

test("official post-approval baseline is selected with explicit non-proof flags", async () => {
  const official = await fixture("valid/approval-official.json");
  const decision = await evaluate({ official });
  const selected = decision.selected;
  assert.ok(selected !== null);

  assert.equal(decision.status, "resolved");
  assert.equal(decision.baselineType, "official_post_approval");
  assert.equal(decision.exitCode, 0);
  assert.equal(decision.exitCodeName, "resolved");
  assert.equal(decision.dataOrigin, "synthetic");
  assert.equal(decision.observed.officialDataOrigin, "synthetic");
  assert.equal(decision.observed.claimDataOrigin, null);
  assert.equal(decision.observed.draftDataOrigin, null);
  assert.equal(decision.asOf, "2026-12-17T01:05:00.000Z");
  assert.equal(decision.authenticityVerified, false);
  assert.equal(decision.authorizationProven, false);
  assert.equal(decision.officialComplianceAssessed, false);
  assert.equal(decision.reviewIsApproval, false);
  assert.equal(decision.authorizesPayment, false);
  assert.equal(decision.generatesShellCommands, false);
  assert.equal(decision.activityComparison, "not_performed");
  assert.equal(selected.baselineType, "official_post_approval");
  assert.equal(selected.sourceAlias, "official-post-approval-record");
  assert.deepEqual(selected.terms, {
    currency: "USDC",
    perCallLimit: "0.25",
    totalLimit: "1.50",
    ttlSeconds: 1800,
    paymentSource: "separate_session",
  });
  assert.equal(selected.approvedAt, "2026-12-17T00:30:00.000Z");
  assert.equal(selected.retrievedAt, "2026-12-17T01:00:00.000Z");
  assert.equal(selected.expiresAt, "2026-12-17T01:00:00.000Z");
  assert.equal(selected.claimCorroborated, false);
  assert.equal(selected.claimIsAuthoritative, false);
  assert.equal(selected.authenticityVerified, false);
  assert.equal(selected.authorizationProven, false);
  assert.ok(hasReason(decision, "OFFICIAL_RECORD_ACCEPTED"));
  assert.ok(hasReason(decision, "BASELINE_EXPIRED"));
  assert.ok(
    decision.limitations.some((entry) => entry.includes("not proof of authorization")),
  );
});

test("TTL expiry boundary is explicit and warnings do not erase the baseline", async () => {
  const official = clone(await fixture("valid/approval-official.json"));
  const source = official["source"] as Record<string, unknown>;
  source["retrievedAt"] = "2026-12-17T00:40:00Z";

  const before = await evaluate({
    official,
    asOf: "2026-12-17T00:59:59Z",
  });
  assert.equal(before.status, "resolved");
  assert.equal(hasReason(before, "BASELINE_EXPIRED"), false);
  assert.ok(before.selected !== null);

  const atBoundary = await evaluate({
    official,
    asOf: "2026-12-17T01:00:00Z",
  });
  assert.equal(atBoundary.status, "resolved");
  assert.equal(hasReason(atBoundary, "BASELINE_EXPIRED"), true);
  assert.ok(atBoundary.selected !== null);
});

test("user transcription is selected only as a non-official claim", async () => {
  const claim = await fixture("valid/approval-claim.json");
  const decision = await evaluate({
    claim,
    asOf: "2026-12-17T02:00:00Z",
  });
  const selected = decision.selected;
  assert.ok(selected !== null);

  assert.equal(decision.status, "resolved");
  assert.equal(decision.baselineType, "user_claim");
  assert.equal(decision.exitCode, 0);
  assert.equal(decision.observed.claimDataOrigin, "synthetic");
  assert.equal(decision.observed.officialDataOrigin, null);
  assert.equal(decision.officialComplianceAssessed, false);
  assert.equal(decision.authorizationProven, false);
  assert.equal(selected.baselineType, "user_claim");
  assert.equal(selected.sourceAlias, "user-transcribed-claim");
  assert.equal(selected.transcribedAt, "2026-12-17T01:05:00.000Z");
  assert.equal(selected.expiresAt, undefined);
  assert.equal(selected.claimIsAuthoritative, false);
  assert.equal(selected.claimCorroborated, false);
  assert.ok(hasReason(decision, "CLAIM_ACCEPTED_NOT_OFFICIAL"));
  assert.ok(
    decision.limitations.some((entry) => entry.includes("cannot establish an official approval baseline")),
  );
});

test("claim matching official terms corroborates, conflicting claim is indeterminate", async () => {
  const official = await fixture("valid/approval-official.json");
  const matchingClaim = clone(await fixture("valid/approval-claim.json"));
  const matchingTerms = matchingClaim["terms"] as Record<string, unknown>;
  matchingTerms["totalLimit"] = "1.50";
  matchingTerms["ttlSeconds"] = 1800;

  const corroborated = await evaluate({
    official,
    claim: matchingClaim,
    asOf: "2026-12-17T01:05:00Z",
  });
  assert.equal(corroborated.status, "resolved");
  assert.equal(corroborated.baselineType, "official_post_approval");
  assert.equal(corroborated.selected?.claimCorroborated, true);
  assert.equal(corroborated.observed.officialDataOrigin, "synthetic");
  assert.equal(corroborated.observed.claimDataOrigin, "synthetic");
  assert.ok(hasReason(corroborated, "CLAIM_CORROBORATES_OFFICIAL"));
  assert.ok(
    corroborated.limitations.some((entry) =>
      entry.includes("do not prove that a claim and an official record describe the same approval"),
    ),
  );

  const conflictingClaim = await fixture("valid/approval-claim.json");
  const conflict = await evaluate({
    official,
    claim: conflictingClaim,
    asOf: "2026-12-17T01:05:00Z",
  });
  assert.equal(conflict.status, "indeterminate");
  assert.equal(conflict.baselineType, "none");
  assert.equal(conflict.selected, null);
  assert.equal(conflict.exitCode, 3);
  assert.equal(conflict.observed.officialDataOrigin, "synthetic");
  assert.equal(conflict.observed.claimDataOrigin, "synthetic");
  assert.ok(hasReason(conflict, "BASELINE_SOURCE_CONFLICT"));
});

test("claim corroboration rejects temporal and provenance conflicts", async () => {
  const official = await fixture("valid/approval-official.json");
  const matchingClaim = clone(await fixture("valid/approval-claim.json"));
  const matchingTerms = matchingClaim["terms"] as Record<string, unknown>;
  matchingTerms["totalLimit"] = "1.50";
  matchingTerms["ttlSeconds"] = 1800;

  const earlyClaim = clone(matchingClaim);
  earlyClaim["transcribedAt"] = "2026-12-16T00:30:00Z";
  const early = await evaluate({
    official,
    claim: earlyClaim,
    asOf: "2026-12-17T01:05:00Z",
  });
  assert.equal(early.status, "indeterminate");
  assert.equal(early.baselineType, "none");
  assert.equal(early.selected, null);
  assert.equal(early.exitCode, 3);
  assert.ok(hasReason(early, "BASELINE_CLAIM_TIME_CONFLICT"));

  const nonSyntheticOfficial = clone(official);
  nonSyntheticOfficial["dataOrigin"] = "user_provided_redacted";
  const syntheticClaim = clone(matchingClaim);
  syntheticClaim["dataOrigin"] = "synthetic";
  const originConflict = await evaluate({
    official: nonSyntheticOfficial,
    claim: syntheticClaim,
    asOf: "2026-12-17T01:05:00Z",
  });
  assert.equal(originConflict.status, "indeterminate");
  assert.equal(originConflict.baselineType, "none");
  assert.equal(originConflict.selected, null);
  assert.ok(hasReason(originConflict, "BASELINE_CLAIM_ORIGIN_CONFLICT"));
  assert.equal(
    originConflict.observed.officialDataOrigin,
    "user_provided_redacted",
  );
  assert.equal(originConflict.observed.claimDataOrigin, "synthetic");
});

test("drafts are never baselines, including drafts that claim eligibility", async () => {
  const draft = await fixture("valid/draft.json");
  const draftOnly = await evaluate({ draft });
  assert.equal(draftOnly.status, "indeterminate");
  assert.equal(draftOnly.baselineType, "none");
  assert.equal(draftOnly.selected, null);
  assert.equal(draftOnly.exitCode, 3);
  assert.equal(draftOnly.observed.draftProvided, true);
  assert.ok(hasReason(draftOnly, "BASELINE_MISSING"));
  assert.ok(hasReason(draftOnly, "BASELINE_DRAFT_EXCLUDED"));

  const claimedEligible = await fixture("invalid/draft-as-baseline.json");
  for (const input of [
    { draft: claimedEligible },
    { official: claimedEligible },
    { claim: claimedEligible },
  ]) {
    const decision = await evaluate(input);
    assert.equal(decision.status, "unsupported_input");
    assert.equal(decision.baselineType, "none");
    assert.equal(decision.selected, null);
    assert.equal(decision.exitCode, 2);
    assert.ok(hasReason(decision, "BASELINE_DRAFT_AS_BASELINE"));
  }

  const validDraftAsOfficial = await evaluate({ official: draft });
  assert.equal(validDraftAsOfficial.status, "unsupported_input");
  assert.ok(hasReason(validDraftAsOfficial, "BASELINE_DRAFT_EXCLUDED"));
});

test("draft target and exact terms are validated even when an official record is present", async () => {
  const official = await fixture("valid/approval-official.json");

  const wrongTargetDraft = clone(await fixture("valid/draft.json"));
  wrongTargetDraft["targetVersion"] = "unknown";
  const wrongTarget = await evaluate({
    official,
    draft: wrongTargetDraft,
  });
  assert.equal(wrongTarget.status, "unsupported_input");
  assert.equal(wrongTarget.baselineType, "none");
  assert.equal(wrongTarget.selected, null);
  assert.equal(wrongTarget.exitCode, 2);
  assert.ok(hasReason(wrongTarget, "BASELINE_TARGET_MISMATCH"));

  const badTermsDraft = clone(await fixture("valid/draft.json"));
  (badTermsDraft["proposedTerms"] as Record<string, unknown>)["perCallLimit"] =
    "99";
  (badTermsDraft["proposedTerms"] as Record<string, unknown>)["totalLimit"] =
    "1.00";
  const badTerms = await evaluate({
    official,
    draft: badTermsDraft,
  });
  assert.equal(badTerms.status, "unsupported_input");
  assert.equal(badTerms.baselineType, "none");
  assert.equal(badTerms.selected, null);
  assert.equal(badTerms.exitCode, 2);
  assert.ok(hasReason(badTerms, "BASELINE_TERMS_INVALID"));
});

test("missing fields, mixed sources, and unsupported versions are rejected conservatively", async () => {
  const official = clone(await fixture("valid/approval-official.json"));
  delete official["source"];
  const missingOfficial = await evaluate({ official });
  assert.equal(missingOfficial.status, "unsupported_input");
  assert.equal(missingOfficial.selected, null);
  assert.ok(hasReason(missingOfficial, "BASELINE_FIELDS_MISSING"));

  const claim = clone(await fixture("valid/approval-claim.json"));
  delete claim["attestation"];
  const missingClaim = await evaluate({ claim });
  assert.equal(missingClaim.status, "unsupported_input");
  assert.ok(hasReason(missingClaim, "BASELINE_FIELDS_MISSING"));

  const claimAsBoth = await fixture("valid/approval-claim.json");
  const mixed = await evaluate({
    official: claimAsBoth,
    claim: claimAsBoth,
  });
  assert.equal(mixed.status, "unsupported_input");
  assert.equal(mixed.baselineType, "none");
  assert.equal(mixed.selected, null);
  assert.ok(hasReason(mixed, "BASELINE_DOCUMENT_UNSUPPORTED"));

  const badVersion = clone(await fixture("valid/approval-official.json"));
  badVersion["schemaVersion"] = "kasp.approval.v2";
  const versionDecision = await evaluate({ official: badVersion });
  assert.equal(versionDecision.status, "unsupported_input");
  assert.ok(hasReason(versionDecision, "BASELINE_DOCUMENT_UNSUPPORTED"));
});

test("target and document-version boundaries reject unknown or mismatched values", async () => {
  const official = await fixture("valid/approval-official.json");

  const mismatch = await evaluate({
    official,
    expectedTargetVersion: "other-kite-2026-12",
  });
  assert.equal(mismatch.status, "unsupported_input");
  assert.equal(mismatch.exitCode, 2);
  assert.ok(hasReason(mismatch, "BASELINE_TARGET_MISMATCH"));

  const unknownExpected = await evaluate({
    official,
    expectedTargetVersion: "unknown",
  });
  assert.equal(unknownExpected.status, "unsupported_input");
  assert.ok(hasReason(unknownExpected, "BASELINE_TARGET_MISSING"));

  const emptyExpected = await evaluate({
    official,
    expectedTargetVersion: "",
  });
  assert.equal(emptyExpected.status, "unsupported_input");
  assert.ok(hasReason(emptyExpected, "BASELINE_TARGET_MISSING"));

  const invalidExpected = await evaluate({
    official,
    expectedTargetVersion: "bad target!",
  });
  assert.equal(invalidExpected.status, "unsupported_input");
  assert.ok(hasReason(invalidExpected, "BASELINE_INPUT_INVALID"));

  const unknownDocTarget = clone(official);
  unknownDocTarget["targetVersion"] = "unknown";
  const docTarget = await evaluate({ official: unknownDocTarget });
  assert.equal(docTarget.status, "unsupported_input");
  assert.ok(hasReason(docTarget, "BASELINE_TARGET_MISMATCH"));
});

test("time boundaries are strict, ordered, and never read the clock", async () => {
  const official = clone(await fixture("valid/approval-official.json"));

  const invalidAsOf = await evaluate({
    official,
    asOf: "2026-12-17T00:45:00+00:00",
  });
  assert.equal(invalidAsOf.status, "unsupported_input");
  assert.equal(invalidAsOf.asOf, null);
  assert.ok(hasReason(invalidAsOf, "BASELINE_TIME_INVALID"));

  const future = await evaluate({
    official,
    asOf: "2026-12-17T00:00:00Z",
  });
  assert.equal(future.status, "indeterminate");
  assert.equal(future.baselineType, "none");
  assert.equal(future.selected, null);
  assert.equal(future.exitCode, 3);
  assert.ok(hasReason(future, "BASELINE_TIME_FUTURE"));

  const outOfOrder = clone(official);
  const source = outOfOrder["source"] as Record<string, unknown>;
  source["retrievedAt"] = "2026-12-17T00:00:00Z";
  const order = await evaluate({
    official: outOfOrder,
    asOf: "2026-12-17T01:05:00Z",
  });
  assert.equal(order.status, "unsupported_input");
  assert.equal(order.baselineType, "none");
  assert.equal(order.selected, null);
  assert.equal(order.exitCode, 2);
  assert.ok(hasReason(order, "BASELINE_TIME_ORDER_INVALID"));

  const claim = await fixture("valid/approval-claim.json");
  const claimFuture = await evaluate({
    claim,
    asOf: "2026-12-17T01:00:00Z",
  });
  assert.equal(claimFuture.status, "indeterminate");
  assert.equal(claimFuture.baselineType, "none");
  assert.equal(claimFuture.selected, null);
  assert.equal(claimFuture.exitCode, 3);
  assert.ok(hasReason(claimFuture, "BASELINE_TIME_FUTURE"));
});

test("sub-millisecond precision is rejected on every time field and expiry boundary", async () => {
  const official = clone(await fixture("valid/approval-official.json"));
  const source = official["source"] as Record<string, unknown>;

  const futureRetrieval = clone(official);
  (futureRetrieval["source"] as Record<string, unknown>)["retrievedAt"] =
    "2026-12-17T01:05:00.0009Z";
  const retrieval = await evaluate({
    official: futureRetrieval,
    asOf: "2026-12-17T01:05:00Z",
  });
  assert.equal(retrieval.status, "unsupported_input");
  assert.equal(retrieval.baselineType, "none");
  assert.equal(retrieval.selected, null);
  assert.equal(retrieval.exitCode, 2);
  assert.ok(hasReason(retrieval, "BASELINE_TIME_INVALID"));

  const lateApproval = clone(official);
  lateApproval["approvedAt"] = "2026-12-17T01:00:00.0009Z";
  const approval = await evaluate({
    official: lateApproval,
    asOf: "2026-12-17T01:05:00Z",
  });
  assert.equal(approval.status, "unsupported_input");
  assert.equal(approval.baselineType, "none");
  assert.equal(approval.selected, null);
  assert.ok(hasReason(approval, "BASELINE_TIME_INVALID"));

  const asOf = await evaluate({
    official,
    asOf: "2026-12-17T01:05:00.0009Z",
  });
  assert.equal(asOf.status, "unsupported_input");
  assert.equal(asOf.asOf, null);
  assert.ok(hasReason(asOf, "BASELINE_TIME_INVALID"));

  const claim = clone(await fixture("valid/approval-claim.json"));
  claim["transcribedAt"] = "2026-12-17T01:05:00.0009Z";
  const transcription = await evaluate({
    claim,
    asOf: "2026-12-17T02:00:00Z",
  });
  assert.equal(transcription.status, "unsupported_input");
  assert.equal(transcription.baselineType, "none");
  assert.ok(hasReason(transcription, "BASELINE_TIME_INVALID"));

  const boundaryOfficial = clone(official);
  (boundaryOfficial["source"] as Record<string, unknown>)["retrievedAt"] =
    "2026-12-17T00:40:00Z";
  const beforeExpiry = await evaluate({
    official: boundaryOfficial,
    asOf: "2026-12-17T00:59:59.999Z",
  });
  assert.equal(beforeExpiry.status, "resolved");
  assert.equal(hasReason(beforeExpiry, "BASELINE_EXPIRED"), false);

  const atExpiry = await evaluate({
    official: boundaryOfficial,
    asOf: "2026-12-17T01:00:00.000Z",
  });
  assert.equal(atExpiry.status, "resolved");
  assert.equal(atExpiry.exitCode, 0);
  assert.equal(hasReason(atExpiry, "BASELINE_EXPIRED"), true);

  const afterExpiry = await evaluate({
    official: boundaryOfficial,
    asOf: "2026-12-17T01:00:00.001Z",
  });
  assert.equal(afterExpiry.status, "resolved");
  assert.equal(hasReason(afterExpiry, "BASELINE_EXPIRED"), true);

  const subMsExpiry = await evaluate({
    official: boundaryOfficial,
    asOf: "2026-12-17T01:00:00.0009Z",
  });
  assert.equal(subMsExpiry.status, "unsupported_input");
  assert.ok(hasReason(subMsExpiry, "BASELINE_TIME_INVALID"));
});

test("amount, currency, TTL, and payment-source boundaries use exact checks", async () => {
  const official = clone(await fixture("valid/approval-official.json"));
  const terms = official["terms"] as Record<string, unknown>;
  terms["perCallLimit"] = "2.00";
  terms["totalLimit"] = "1.00";
  const moneyInvalid = await evaluate({ official });
  assert.equal(moneyInvalid.status, "unsupported_input");
  assert.equal(moneyInvalid.selected, null);
  assert.ok(hasReason(moneyInvalid, "BASELINE_TERMS_INVALID"));

  for (const ttlSeconds of [0, 31536001, 1.5]) {
    const invalidTtl = clone(await fixture("valid/approval-official.json"));
    (invalidTtl["terms"] as Record<string, unknown>)["ttlSeconds"] = ttlSeconds;
    const decision = await evaluate({ official: invalidTtl });
    assert.equal(decision.status, "unsupported_input");
    assert.equal(decision.selected, null);
  }

  const unknownSource = clone(await fixture("valid/approval-official.json"));
  (unknownSource["terms"] as Record<string, unknown>)["paymentSource"] =
    "undetermined";
  const sourceDecision = await evaluate({ official: unknownSource });
  assert.equal(sourceDecision.status, "resolved");
  assert.ok(hasReason(sourceDecision, "BASELINE_PAYMENT_SOURCE_UNKNOWN"));
});

test("reason codes and decisions never echo untrusted values", async () => {
  const official = clone(await fixture("valid/approval-official.json"));
  const source = official["source"] as Record<string, unknown>;
  source["sourceId"] = "PRIVATE-MARKER";
  source["artifactSha256"] = "deadbeef".repeat(8);
  const decision = await evaluate({ official });
  assert.equal(decision.status, "resolved");
  const serialized = JSON.stringify(decision);
  assert.equal(serialized.includes("PRIVATE-MARKER"), false);
  assert.equal(serialized.includes("deadbeef".repeat(8)), false);
  assert.ok(decision.reasons.every((item) => !item.message.includes("PRIVATE")));

  const injected = clone(await fixture("valid/approval-official.json"));
  injected["SECRET-MARKER"] = "LEAK-MARKER";
  const invalid = await evaluate({ official: injected });
  assert.equal(invalid.status, "unsupported_input");
  assert.equal(JSON.stringify(invalid).includes("LEAK-MARKER"), false);
  assert.equal(JSON.stringify(invalid).includes("SECRET-MARKER"), false);

  const markerTarget = await evaluate({
    official: await fixture("valid/approval-official.json"),
    expectedTargetVersion: "SECRET-MARKER",
  });
  assert.equal(markerTarget.status, "unsupported_input");
  assert.equal(JSON.stringify(markerTarget).includes("SECRET-MARKER"), false);
});

test("selection is deterministic, immutable, and maps statuses to exit codes", async () => {
  const official = await fixture("valid/approval-official.json");
  const snapshot = structuredClone(official);
  const first = await evaluate({ official });
  const second = await evaluate({ official });
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.deepEqual(official, snapshot);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.reasons), true);
  assert.equal(Object.isFrozen(first.selected), true);
  assert.equal(Object.isFrozen(first.selected?.terms), true);
  assert.equal(first.selected?.terms, first.selected?.terms);
  assert.equal(baselineExitCode(first), 0);

  assert.deepEqual(BASELINE_EXIT_CODES, {
    resolved: 0,
    unsupported_input: 2,
    indeterminate: 3,
  });
  assert.equal(BASELINE_RESERVED_EXIT_CODES.discrepancy_detected, 1);
  assert.equal(BASELINE_EXIT_CODE_NAMES[0], "resolved");
  assert.equal(BASELINE_EXIT_CODE_NAMES[1], "discrepancy_detected");
  assert.equal(BASELINE_EXIT_CODE_NAMES[2], "unsupported_input");
  assert.equal(BASELINE_EXIT_CODE_NAMES[3], "indeterminate");

  const claimOnly = await evaluate({
    claim: await fixture("valid/approval-claim.json"),
    asOf: "2026-12-17T02:00:00Z",
  });
  const draftOnly = await evaluate({ draft: await fixture("valid/draft.json") });
  for (const decision of [first, claimOnly, draftOnly]) {
    assert.equal(decision.exitCode, BASELINE_EXIT_CODES[decision.status]);
    assert.equal(decision.exitCodeName, BASELINE_EXIT_CODE_NAMES[decision.exitCode]);
    assert.notEqual(decision.exitCode, 1);
  }

  const terms = first.selected?.terms;
  assert.ok(terms !== undefined);
  const numericEquivalent = { ...terms, totalLimit: "1.5" };
  assert.equal(compareBaselineTerms(terms, numericEquivalent), true);
  assert.equal(
    compareBaselineTerms(terms, { ...terms, totalLimit: "2.00" }),
    false,
  );
});

test("baseline module has no network, shell, clock, randomness, or credential path", async () => {
  const sourceDir = join(packageRoot, "src", "baseline");
  const sourceFiles = (await readdir(sourceDir)).filter((file) =>
    file.endsWith(".ts"),
  );
  assert.ok(sourceFiles.length >= 3);
  for (const file of sourceFiles) {
    const source = await readFile(join(sourceDir, file), "utf8");
    assert.doesNotMatch(
      source,
      /node:(?:child_process|http|https|net|tls|dns)|from\s+["'](?:node:)?(?:child_process|http|https|net|tls|dns|fs)["']/u,
      `${file} imports a forbidden network, process, or filesystem module`,
    );
    assert.doesNotMatch(
      source,
      /\b(?:fetch\s*\(|XMLHttpRequest|WebSocket|spawn\s*\(|execFile\s*\(|execSync|execFileSync|child_process)\b/u,
      `${file} references process execution or network APIs`,
    );
    assert.doesNotMatch(
      source,
      /\b(?:Date\.now|Math\.random|randomUUID|performance\.now)\b|new\s+Date\s*\(\s*\)/u,
      `${file} reads the clock or creates random identifiers`,
    );
    assert.doesNotMatch(
      source,
      /(?:\.env\b|\.kite-passport\b|\bkpass\b|\bksearch\b|process\.env|process\.argv)/u,
      `${file} references credentials, external commands, or ambient process input`,
    );
  }
});
