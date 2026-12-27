import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import {
  RECONCILE_EXIT_CODES,
  RECONCILE_EXIT_CODE_NAMES,
  RECONCILE_RULE_IDS,
  type ReconcileInput,
  type ReconcileOutput,
  type ReconcileScopeEvidence,
} from "../../src/reconcile/types.js";
import {
  reconcileActivity,
  reconcileExitCode,
  serializeReconcileJson,
} from "../../src/reconcile/reconcile.js";
import { findPackageRoot } from "../../src/paths.js";
import { loadSchemaBundle, type SchemaBundle } from "../../src/schema.js";

const packageRoot = findPackageRoot();
const TARGET = "synthetic-kite-2026-12";
const AS_OF = "2026-12-17T02:05:00Z";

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

async function officialBaseline(): Promise<Record<string, unknown>> {
  const official = clone(await fixture("valid/approval-official.json"));
  official["approvedAt"] = "2026-12-17T00:00:00Z";
  const source = official["source"] as Record<string, unknown>;
  source["retrievedAt"] = "2026-12-17T00:30:00Z";
  const terms = official["terms"] as Record<string, unknown>;
  terms["ttlSeconds"] = 14400;
  return official;
}

async function activityPage(): Promise<Record<string, unknown>> {
  return clone(await fixture("valid/activity-page.json"));
}

function defaultScope(): ReconcileScopeEvidence {
  return {
    targetVersion: TARGET,
    serviceIds: ["service-synthetic-weather"],
    sessionIds: ["session-synthetic-001"],
    assetBindings: [
      {
        currency: "USDC",
        chain: "synthetic-chain",
        assetId: "synthetic-usdc-6",
        decimals: 6,
      },
    ],
  };
}

function makePage(
  pageNumber: number,
  records: readonly Record<string, unknown>[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: "kasp.activity.v1",
    kind: "activity_page",
    dataOrigin: "synthetic",
    source: {
      provider: "synthetic-activity-export",
      exportedAt: "2026-12-17T02:00:00Z",
      redaction: "partial",
    },
    coverage: {
      declaredScope: "subset",
      pageNumber,
      recordsOnPage: records.length,
      hasNextPage: false,
      truncated: false,
      ...overrides,
    },
    records,
  };
}

function makeRecord(
  recordId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    recordId,
    occurredAt: "2026-12-17T01:10:00Z",
    serviceId: "service-synthetic-weather",
    sessionId: "session-synthetic-001",
    amount: {
      atomicAmount: "125000",
      asset: {
        chain: "synthetic-chain",
        assetId: "synthetic-usdc-6",
        decimals: 6,
        symbol: "USDC",
      },
    },
    paymentSource: "separate_session",
    status: "observed",
    ...overrides,
  };
}

function withAtomicAmount(
  record: Record<string, unknown>,
  atomicAmount: string,
): Record<string, unknown> {
  const copy = clone(record);
  (copy["amount"] as Record<string, unknown>)["atomicAmount"] = atomicAmount;
  return copy;
}

interface ReconcileOverrides {
  readonly official?: unknown;
  readonly claim?: unknown;
  readonly draft?: unknown;
  readonly policy?: unknown;
  readonly activityPages?: readonly unknown[];
  readonly scope?: unknown;
  readonly asOf?: string;
  readonly expectedTargetVersion?: string;
}

async function reconcile(
  overrides: ReconcileOverrides = {},
): Promise<ReconcileOutput> {
  const input: ReconcileInput = {
    asOf: overrides.asOf ?? AS_OF,
    expectedTargetVersion: overrides.expectedTargetVersion ?? TARGET,
    activityPages: overrides.activityPages ?? [await activityPage()],
    schema: await schema(),
    ...(overrides.official === undefined ? {} : { official: overrides.official }),
    ...(overrides.claim === undefined ? {} : { claim: overrides.claim }),
    ...(overrides.draft === undefined ? {} : { draft: overrides.draft }),
    ...(overrides.policy === undefined ? {} : { policy: overrides.policy }),
    ...(overrides.scope === undefined
      ? {}
      : { scope: overrides.scope as ReconcileScopeEvidence }),
  };
  return reconcileActivity(input);
}

function hasRule(output: ReconcileOutput, ruleId: string): boolean {
  return output.report.findings.some((finding) => finding.ruleId === ruleId);
}

async function assertSchemaValid(output: ReconcileOutput): Promise<void> {
  const validation = (await schema()).validate(output.report);
  assert.equal(
    validation.valid,
    true,
    JSON.stringify(validation.issues, null, 2),
  );
}

test("official baseline with associated activity passes only covered fields", async () => {
  const official = await officialBaseline();
  const output = await reconcile({
    official,
    scope: defaultScope(),
  });
  await assertSchemaValid(output);

  assert.equal(output.conclusion, "no_discrepancy_in_covered_fields");
  assert.equal(output.exitCode, 0);
  assert.equal(output.exitCodeName, "no_discrepancy_in_covered_fields");
  assert.equal(output.report.baselineType, "official_post_approval");
  assert.equal(output.report.dataOrigin, "synthetic");
  assert.equal(output.report.coverage.scope, "subset");
  assert.equal(output.report.coverage.pagesProvided, 1);
  assert.equal(output.report.coverage.recordsExamined, 2);
  assert.equal(output.report.coverage.providerCoverageClaim, "subset");
  assert.deepEqual(output.report.findings, []);
  assert.ok(
    output.report.limitations.some((entry) =>
      entry.includes("official post-approval record"),
    ),
  );
  assert.ok(
    output.report.limitations.some((entry) =>
      entry.includes("subset of activity records"),
    ),
  );
  assert.equal(
    serializeReconcileJson(output).includes("synthetic-event-001"),
    false,
  );
});

test("user claim uses an explicit external time window and stays claim-only", async () => {
  const claim = await fixture("valid/approval-claim.json");
  const scope = {
    ...defaultScope(),
    timeWindow: {
      from: "2026-12-17T01:00:00Z",
      to: "2026-12-17T02:00:00Z",
    },
  };
  const output = await reconcile({
    claim,
    scope,
    asOf: "2026-12-17T02:05:00Z",
  });
  await assertSchemaValid(output);

  assert.equal(output.conclusion, "no_discrepancy_in_covered_fields");
  assert.equal(output.exitCode, 0);
  assert.equal(output.report.baselineType, "user_claim");
  assert.ok(
    output.report.limitations.some((entry) =>
      entry.includes("user-transcribed claim only"),
    ),
  );
  assert.ok(
    output.report.limitations.some((entry) =>
      entry.includes("not an official authorization check"),
    ),
  );
});

test("a user policy is never substituted for an approval baseline", async () => {
  const policy = await fixture("valid/policy-trusted.json");
  const output = await reconcile({
    policy,
    scope: defaultScope(),
  });
  await assertSchemaValid(output);

  assert.equal(output.report.baselineType, "none");
  assert.equal(output.conclusion, "indeterminate");
  assert.equal(output.exitCode, 3);
  assert.ok(hasRule(output, RECONCILE_RULE_IDS.baselineUnavailable));
  assert.ok(
    output.report.limitations.some((entry) =>
      entry.includes("not substituted for an approval baseline"),
    ),
  );
});

test("per-call and total limit discrepancies are exact and distinct", async () => {
  const perCallOfficial = await officialBaseline();
  (perCallOfficial["terms"] as Record<string, unknown>)["perCallLimit"] =
    "0.10";
  const perCall = await reconcile({
    official: perCallOfficial,
    scope: defaultScope(),
  });
  await assertSchemaValid(perCall);
  assert.equal(perCall.conclusion, "discrepancy_detected");
  assert.equal(perCall.exitCode, 1);
  assert.ok(hasRule(perCall, RECONCILE_RULE_IDS.perCallLimit));
  assert.equal(hasRule(perCall, RECONCILE_RULE_IDS.totalLimit), false);

  const totalOfficial = await officialBaseline();
  (totalOfficial["terms"] as Record<string, unknown>)["perCallLimit"] =
    "0.20";
  (totalOfficial["terms"] as Record<string, unknown>)["totalLimit"] = "0.25";
  const totalPage = makePage(1, [
    makeRecord("total-only-1"),
    makeRecord("total-only-2"),
    makeRecord("total-only-3"),
  ]);
  const total = await reconcile({
    official: totalOfficial,
    activityPages: [totalPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(total);
  assert.equal(total.conclusion, "discrepancy_detected");
  assert.equal(total.exitCode, 1);
  assert.ok(hasRule(total, RECONCILE_RULE_IDS.totalLimit));
  assert.equal(hasRule(total, RECONCILE_RULE_IDS.perCallLimit), false);
});

test("payment source mismatch and time-window violations are discrepancies", async () => {
  const page = await activityPage();
  const records = page["records"] as Record<string, unknown>[];
  records[0]!["paymentSource"] = "allowance";
  const sourceOutput = await reconcile({
    official: await officialBaseline(),
    activityPages: [page],
    scope: defaultScope(),
  });
  await assertSchemaValid(sourceOutput);
  assert.equal(sourceOutput.conclusion, "discrepancy_detected");
  assert.ok(hasRule(sourceOutput, RECONCILE_RULE_IDS.paymentSource));

  const latePage = makePage(1, [
    makeRecord("late-event", { occurredAt: "2026-12-17T05:00:00Z" }),
  ]);
  (latePage["source"] as Record<string, unknown>)["exportedAt"] =
    "2026-12-17T05:30:00Z";
  const lateOutput = await reconcile({
    official: await officialBaseline(),
    activityPages: [latePage],
    scope: defaultScope(),
    asOf: "2026-12-17T06:00:00Z",
  });
  await assertSchemaValid(lateOutput);
  assert.equal(lateOutput.conclusion, "discrepancy_detected");
  assert.ok(hasRule(lateOutput, RECONCILE_RULE_IDS.timeWindow));
});

test("TTL window boundaries are exact and sub-millisecond record times are unsupported", async () => {
  const official = await officialBaseline();
  const startPage = makePage(1, [
    makeRecord("window-start", { occurredAt: "2026-12-17T00:00:00Z" }),
  ]);
  const startOutput = await reconcile({
    official,
    activityPages: [startPage],
    scope: defaultScope(),
    asOf: "2026-12-17T04:00:00Z",
  });
  await assertSchemaValid(startOutput);
  assert.equal(startOutput.conclusion, "no_discrepancy_in_covered_fields");

  const endPage = makePage(1, [
    makeRecord("window-end", { occurredAt: "2026-12-17T04:00:00Z" }),
  ]);
  (endPage["source"] as Record<string, unknown>)["exportedAt"] =
    "2026-12-17T04:00:00Z";
  const endOutput = await reconcile({
    official,
    activityPages: [endPage],
    scope: defaultScope(),
    asOf: "2026-12-17T04:00:00Z",
  });
  await assertSchemaValid(endOutput);
  assert.equal(endOutput.conclusion, "discrepancy_detected");
  assert.ok(hasRule(endOutput, RECONCILE_RULE_IDS.timeWindow));

  const subMsPage = makePage(1, [
    makeRecord("sub-ms", { occurredAt: "2026-12-17T01:00:00.0009Z" }),
  ]);
  const subMs = await reconcile({
    official,
    activityPages: [subMsPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(subMs);
  assert.equal(subMs.conclusion, "unsupported_input");
  assert.ok(hasRule(subMs, RECONCILE_RULE_IDS.timeWindow));
});

test("explicit discrepancy takes priority over coverage gaps", async () => {
  const official = await officialBaseline();
  (official["terms"] as Record<string, unknown>)["perCallLimit"] = "0.10";
  const page = makePage(1, [makeRecord("priority-event")], {
    declaredScope: "declared_complete_by_provider",
    totalRecords: 2,
    hasNextPage: true,
    nextCursor: "next",
  });
  const output = await reconcile({
    official,
    activityPages: [page],
    scope: defaultScope(),
  });
  await assertSchemaValid(output);
  assert.equal(output.conclusion, "discrepancy_detected");
  assert.equal(output.exitCode, 1);
  assert.ok(hasRule(output, RECONCILE_RULE_IDS.perCallLimit));
  assert.ok(hasRule(output, RECONCILE_RULE_IDS.coverageClaimUnsupported));
  assert.ok(
    output.report.coverage.limitations.some((entry) =>
      entry.includes("complete"),
    ),
  );
});

test("duplicate pages and duplicate events are not double counted", async () => {
  const official = await officialBaseline();
  (official["terms"] as Record<string, unknown>)["totalLimit"] = "0.30";
  const page = await activityPage();
  const duplicatePage = await reconcile({
    official,
    activityPages: [page, clone(page)],
    scope: defaultScope(),
  });
  await assertSchemaValid(duplicatePage);
  assert.equal(duplicatePage.conclusion, "indeterminate");
  assert.equal(duplicatePage.exitCode, 3);
  assert.ok(hasRule(duplicatePage, RECONCILE_RULE_IDS.duplicatePage));
  assert.ok(hasRule(duplicatePage, RECONCILE_RULE_IDS.duplicateEvent));
  assert.equal(hasRule(duplicatePage, RECONCILE_RULE_IDS.totalLimit), false);

  const first = makeRecord("duplicate-event");
  const pageWithDuplicateEvent = makePage(1, [first, clone(first)]);
  const duplicateEvent = await reconcile({
    official,
    activityPages: [pageWithDuplicateEvent],
    scope: defaultScope(),
  });
  await assertSchemaValid(duplicateEvent);
  assert.equal(duplicateEvent.conclusion, "indeterminate");
  assert.ok(hasRule(duplicateEvent, RECONCILE_RULE_IDS.duplicateEvent));
  assert.equal(hasRule(duplicateEvent, RECONCILE_RULE_IDS.totalLimit), false);
});

test("conflicting duplicate record IDs are excluded regardless of order", async () => {
  const official = await officialBaseline();
  const low = makeRecord("conflicting-id");
  const high = withAtomicAmount(low, "300000");

  for (const records of [
    [low, high],
    [high, low],
  ]) {
    const page = makePage(1, records);
    const output = await reconcile({
      official,
      activityPages: [page],
      scope: defaultScope(),
    });
    await assertSchemaValid(output);
    assert.equal(output.conclusion, "indeterminate");
    assert.equal(output.exitCode, 3);
    assert.ok(hasRule(output, RECONCILE_RULE_IDS.duplicateEvent));
    assert.equal(hasRule(output, RECONCILE_RULE_IDS.perCallLimit), false);
    assert.equal(hasRule(output, RECONCILE_RULE_IDS.totalLimit), false);
  }

  const crossPageA = makePage(1, [low]);
  const crossPageB = makePage(2, [high]);
  for (const pages of [
    [crossPageA, crossPageB],
    [crossPageB, crossPageA],
  ]) {
    const output = await reconcile({
      official,
      activityPages: pages,
      scope: defaultScope(),
    });
    await assertSchemaValid(output);
    assert.equal(output.conclusion, "indeterminate");
    assert.ok(hasRule(output, RECONCILE_RULE_IDS.duplicateEvent));
    assert.equal(hasRule(output, RECONCILE_RULE_IDS.perCallLimit), false);
  }

  const trustedOverLimit = withAtomicAmount(
    makeRecord("trusted-over-limit"),
    "300000",
  );
  const mixedPage = makePage(1, [low, high, trustedOverLimit]);
  const trusted = await reconcile({
    official,
    activityPages: [mixedPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(trusted);
  assert.equal(trusted.conclusion, "discrepancy_detected");
  assert.equal(trusted.exitCode, 1);
  assert.ok(hasRule(trusted, RECONCILE_RULE_IDS.perCallLimit));
});

test("untrusted duplicate pages cannot hide or manufacture a trusted discrepancy", async () => {
  const official = await officialBaseline();
  const trustedRecord = withAtomicAmount(
    makeRecord("cross-source-id"),
    "300000",
  );
  const untrustedSame = clone(trustedRecord);
  const untrustedLow = withAtomicAmount(trustedRecord, "125000");

  const trustedPage = makePage(1, [trustedRecord]);
  const untrustedPage = makePage(2, [untrustedSame]);
  untrustedPage["dataOrigin"] = "user_provided_redacted";

  for (const pages of [
    [trustedPage, untrustedPage],
    [untrustedPage, trustedPage],
  ]) {
    const output = await reconcile({
      official,
      activityPages: pages,
      scope: defaultScope(),
    });
    await assertSchemaValid(output);
    assert.equal(output.conclusion, "discrepancy_detected");
    assert.equal(output.exitCode, 1);
    assert.ok(hasRule(output, RECONCILE_RULE_IDS.perCallLimit));
    assert.ok(hasRule(output, RECONCILE_RULE_IDS.sourceIssue));
  }

  const trustedLowPage = makePage(1, [trustedRecord]);
  const untrustedLowPage = makePage(2, [untrustedLow]);
  untrustedLowPage["dataOrigin"] = "user_provided_redacted";
  const lowOutput = await reconcile({
    official,
    activityPages: [trustedLowPage, untrustedLowPage],
    scope: defaultScope(),
  });
  assert.equal(lowOutput.conclusion, "discrepancy_detected");
  assert.ok(hasRule(lowOutput, RECONCILE_RULE_IDS.perCallLimit));

  const earlyExportPage = makePage(1, [trustedRecord]);
  (earlyExportPage["source"] as Record<string, unknown>)["exportedAt"] =
    "2026-12-17T01:00:00Z";
  const lateExportPage = makePage(2, [clone(trustedRecord)]);
  for (const pages of [
    [earlyExportPage, lateExportPage],
    [lateExportPage, earlyExportPage],
  ]) {
    const output = await reconcile({
      official,
      activityPages: pages,
      scope: defaultScope(),
    });
    assert.equal(output.conclusion, "discrepancy_detected");
    assert.ok(hasRule(output, RECONCILE_RULE_IDS.perCallLimit));
    assert.ok(hasRule(output, RECONCILE_RULE_IDS.timeWindow));
  }
});

test("lower-bound total exceedance survives unassociated records", async () => {
  const official = await officialBaseline();
  (official["terms"] as Record<string, unknown>)["perCallLimit"] = "0.25";
  (official["terms"] as Record<string, unknown>)["totalLimit"] = "0.25";
  const page = makePage(1, [
    makeRecord("lower-1"),
    makeRecord("lower-2"),
    makeRecord("lower-3"),
    makeRecord("unassociated-allowance", {
      sessionId: "other-session",
      paymentSource: "allowance",
    }),
  ]);
  const output = await reconcile({
    official,
    activityPages: [page],
    scope: defaultScope(),
  });
  await assertSchemaValid(output);
  assert.equal(output.conclusion, "discrepancy_detected");
  assert.equal(output.exitCode, 1);
  assert.ok(hasRule(output, RECONCILE_RULE_IDS.totalLimit));
  assert.equal(hasRule(output, RECONCILE_RULE_IDS.paymentSource), false);
  assert.ok(
    output.report.limitations.some((entry) =>
      entry.includes("reported total is a lower bound"),
    ),
  );
});

test("missing asset binding still checks associated payment source and time", async () => {
  const official = await officialBaseline();
  const page = makePage(1, [
    makeRecord("bindingless-source", { paymentSource: "allowance" }),
  ]);
  const output = await reconcile({
    official,
    activityPages: [page],
    scope: { ...defaultScope(), assetBindings: [] },
  });
  await assertSchemaValid(output);
  assert.equal(output.conclusion, "discrepancy_detected");
  assert.equal(output.exitCode, 1);
  assert.ok(hasRule(output, RECONCILE_RULE_IDS.paymentSource));
  assert.ok(hasRule(output, RECONCILE_RULE_IDS.assetMismatch));
  assert.equal(hasRule(output, RECONCILE_RULE_IDS.perCallLimit), false);

  const unassociatedPage = makePage(1, [
    makeRecord("unassociated-source", {
      sessionId: "other-session",
      paymentSource: "allowance",
    }),
  ]);
  const unassociated = await reconcile({
    official,
    activityPages: [unassociatedPage],
    scope: defaultScope(),
  });
  assert.equal(unassociated.conclusion, "indeterminate");
  assert.equal(hasRule(unassociated, RECONCILE_RULE_IDS.paymentSource), false);

  const claim = await fixture("valid/approval-claim.json");
  const claimPage = makePage(1, [
    makeRecord("claim-source", { paymentSource: "allowance" }),
  ]);
  const claimOutput = await reconcile({
    claim,
    activityPages: [claimPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(claimOutput);
  assert.equal(claimOutput.conclusion, "discrepancy_detected");
  assert.ok(hasRule(claimOutput, RECONCILE_RULE_IDS.paymentSource));
  assert.ok(hasRule(claimOutput, RECONCILE_RULE_IDS.timeWindow));
});

test("page export contradictions and claim TTL/query-window conflicts stay indeterminate", async () => {
  const official = await officialBaseline();
  (official["terms"] as Record<string, unknown>)["perCallLimit"] = "0.10";
  const exportContradictionPage = makePage(1, [
    makeRecord("after-export", { occurredAt: "2026-12-17T02:30:00Z" }),
  ]);
  const exportContradiction = await reconcile({
    official,
    activityPages: [exportContradictionPage],
    scope: defaultScope(),
    asOf: "2026-12-17T03:00:00Z",
  });
  await assertSchemaValid(exportContradiction);
  assert.equal(exportContradiction.conclusion, "indeterminate");
  assert.ok(hasRule(exportContradiction, RECONCILE_RULE_IDS.timeWindow));
  assert.equal(
    hasRule(exportContradiction, RECONCILE_RULE_IDS.perCallLimit),
    false,
  );

  const claim = await fixture("valid/approval-claim.json");
  const claimPage = makePage(1, [
    makeRecord("claim-span-1", { occurredAt: "2026-12-17T00:20:00Z" }),
    makeRecord("claim-span-2", { occurredAt: "2026-12-17T01:30:00Z" }),
  ]);
  const claimOutput = await reconcile({
    claim,
    activityPages: [claimPage],
    scope: {
      ...defaultScope(),
      timeWindow: {
        from: "2026-12-17T00:00:00Z",
        to: "2026-12-17T02:00:00Z",
      },
    },
    asOf: "2026-12-17T02:05:00Z",
  });
  await assertSchemaValid(claimOutput);
  assert.equal(claimOutput.conclusion, "indeterminate");
  assert.ok(hasRule(claimOutput, RECONCILE_RULE_IDS.timeWindow));
  assert.ok(
    claimOutput.report.limitations.some((entry) =>
      entry.includes("cannot widen the baseline TTL"),
    ),
  );
  assert.equal(
    claimOutput.report.findings.some(
      (finding) => finding.expectedSource.evidencePath === "/expiresAt",
    ),
    false,
  );
});

test("untrusted export-time records cannot prove payment-source discrepancies alone", async () => {
  const official = await officialBaseline();
  const untrustedPage = makePage(1, [
    makeRecord("after-export-allowance", {
      occurredAt: "2026-12-17T01:10:00Z",
      paymentSource: "allowance",
    }),
  ]);
  (untrustedPage["source"] as Record<string, unknown>)["exportedAt"] =
    "2026-12-17T01:00:00Z";
  const untrusted = await reconcile({
    official,
    activityPages: [untrustedPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(untrusted);
  assert.equal(untrusted.conclusion, "indeterminate");
  assert.equal(untrusted.exitCode, 3);
  assert.equal(
    hasRule(untrusted, RECONCILE_RULE_IDS.paymentSource),
    false,
  );

  const bindinglessPage = makePage(1, [
    makeRecord("bindingless-allowance", { paymentSource: "allowance" }),
  ]);
  const bindingless = await reconcile({
    official,
    activityPages: [bindinglessPage],
    scope: { ...defaultScope(), assetBindings: [] },
  });
  await assertSchemaValid(bindingless);
  assert.equal(bindingless.conclusion, "discrepancy_detected");
  assert.equal(bindingless.exitCode, 1);
  assert.ok(hasRule(bindingless, RECONCILE_RULE_IDS.paymentSource));
});

test("future export pages are excluded before grouping and cannot mask trusted discrepancies", async () => {
  const official = await officialBaseline();
  const futurePage = makePage(1, [
    makeRecord("future-over-limit", { occurredAt: "2026-12-17T01:10:00Z" }),
  ]);
  (futurePage["source"] as Record<string, unknown>)["exportedAt"] =
    "2026-12-18T01:00:00Z";
  const futureOutput = await reconcile({
    official,
    activityPages: [futurePage],
    scope: defaultScope(),
  });
  await assertSchemaValid(futureOutput);
  assert.equal(futureOutput.conclusion, "indeterminate");
  assert.equal(futureOutput.exitCode, 3);
  assert.ok(hasRule(futureOutput, RECONCILE_RULE_IDS.sourceIssue));
  assert.equal(
    hasRule(futureOutput, RECONCILE_RULE_IDS.perCallLimit),
    false,
  );

  const trustedOverLimit = withAtomicAmount(
    makeRecord("future-mixed-id"),
    "300000",
  );
  const futureSameId = withAtomicAmount(
    makeRecord("future-mixed-id"),
    "125000",
  );
  const trustedPage = makePage(1, [trustedOverLimit]);
  const futureMixedPage = makePage(2, [futureSameId]);
  (futureMixedPage["source"] as Record<string, unknown>)["exportedAt"] =
    "2026-12-18T01:00:00Z";
  for (const pages of [
    [trustedPage, futureMixedPage],
    [futureMixedPage, trustedPage],
  ]) {
    const output = await reconcile({
      official,
      activityPages: pages,
      scope: defaultScope(),
    });
    await assertSchemaValid(output);
    assert.equal(output.conclusion, "discrepancy_detected");
    assert.equal(output.exitCode, 1);
    assert.ok(hasRule(output, RECONCILE_RULE_IDS.perCallLimit));
    assert.ok(hasRule(output, RECONCILE_RULE_IDS.sourceIssue));
  }
});

test("observed and failed duplicates of the same event are excluded as a status conflict", async () => {
  const official = await officialBaseline();
  const observedLow = makeRecord("status-conflict-id");
  const failedLow = makeRecord("status-conflict-id", { status: "failed" });
  for (const records of [
    [observedLow, failedLow],
    [failedLow, observedLow],
  ]) {
    const page = makePage(1, records);
    const output = await reconcile({
      official,
      activityPages: [page],
      scope: defaultScope(),
    });
    await assertSchemaValid(output);
    assert.equal(output.conclusion, "indeterminate");
    assert.equal(output.exitCode, 3);
    assert.ok(hasRule(output, RECONCILE_RULE_IDS.duplicateEvent));
    assert.equal(hasRule(output, RECONCILE_RULE_IDS.perCallLimit), false);
  }

  const observedHigh = withAtomicAmount(observedLow, "300000");
  const pageWithHigh = makePage(1, [observedHigh, failedLow]);
  const highOutput = await reconcile({
    official,
    activityPages: [pageWithHigh],
    scope: defaultScope(),
  });
  await assertSchemaValid(highOutput);
  assert.equal(highOutput.conclusion, "indeterminate");
  assert.equal(highOutput.exitCode, 3);
  assert.ok(hasRule(highOutput, RECONCILE_RULE_IDS.duplicateEvent));
  assert.equal(hasRule(highOutput, RECONCILE_RULE_IDS.perCallLimit), false);

  const crossObserved = makePage(1, [observedHigh]);
  const crossFailed = makePage(2, [failedLow]);
  for (const pages of [
    [crossObserved, crossFailed],
    [crossFailed, crossObserved],
  ]) {
    const output = await reconcile({
      official,
      activityPages: pages,
      scope: defaultScope(),
    });
    assert.equal(output.conclusion, "indeterminate");
    assert.equal(output.exitCode, 3);
    assert.ok(hasRule(output, RECONCILE_RULE_IDS.duplicateEvent));
    assert.equal(hasRule(output, RECONCILE_RULE_IDS.perCallLimit), false);
  }

  const trustedOverLimit = makePage(2, [
    withAtomicAmount(makeRecord("independent-over-limit"), "300000"),
  ]);
  const independent = await reconcile({
    official,
    activityPages: [makePage(1, [observedLow, failedLow]), trustedOverLimit],
    scope: defaultScope(),
  });
  assert.equal(independent.conclusion, "discrepancy_detected");
  assert.equal(independent.exitCode, 1);
  assert.ok(hasRule(independent, RECONCILE_RULE_IDS.perCallLimit));

  const failedOnly = await reconcile({
    official,
    activityPages: [makePage(1, [failedLow])],
    scope: defaultScope(),
  });
  assert.equal(failedOnly.conclusion, "indeterminate");
  assert.equal(hasRule(failedOnly, RECONCILE_RULE_IDS.perCallLimit), false);
  assert.ok(
    failedOnly.report.limitations.some((entry) =>
      entry.includes("Failed activity records were excluded"),
    ),
  );
});

test("identical failed duplicates remain indeterminate beside independent observed records", async () => {
  const official = await officialBaseline();
  const failed = makeRecord("failed-duplicate", { status: "failed" });
  const observed = makeRecord("independent-observed");
  const output = await reconcile({
    official,
    activityPages: [makePage(1, [failed, clone(failed), observed])],
    scope: defaultScope(),
  });
  await assertSchemaValid(output);

  assert.equal(output.conclusion, "indeterminate");
  assert.equal(output.exitCode, 3);
  assert.ok(hasRule(output, RECONCILE_RULE_IDS.duplicateEvent));
  assert.equal(hasRule(output, RECONCILE_RULE_IDS.perCallLimit), false);
  assert.equal(hasRule(output, RECONCILE_RULE_IDS.totalLimit), false);
});

test("page-order metamorphisms keep semantic findings stable while reporting order defects", async () => {
  const official = await officialBaseline();
  const trustedOverLimit = withAtomicAmount(
    makeRecord("order-stable-over-limit"),
    "300000",
  );
  const futureDuplicate = makeRecord("order-stable-over-limit");
  const trustedPage = makePage(1, [trustedOverLimit]);
  const futurePage = makePage(2, [futureDuplicate]);
  (futurePage["source"] as Record<string, unknown>)["exportedAt"] =
    "2026-12-18T01:00:00Z";

  const forward = await reconcile({
    official,
    activityPages: [trustedPage, futurePage],
    scope: defaultScope(),
  });
  const reversed = await reconcile({
    official,
    activityPages: [futurePage, trustedPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(forward);
  await assertSchemaValid(reversed);

  assert.equal(forward.conclusion, "discrepancy_detected");
  assert.equal(reversed.conclusion, "discrepancy_detected");
  const semanticFindings = (output: ReconcileOutput) =>
    output.report.findings.filter(
      (finding) => finding.ruleId !== RECONCILE_RULE_IDS.pageOrder,
    );
  assert.deepEqual(semanticFindings(forward), semanticFindings(reversed));
  assert.ok(hasRule(reversed, RECONCILE_RULE_IDS.pageOrder));
});

test("synthetic and non-synthetic provenance is isolated in both directions and across pages", async () => {
  const syntheticOfficial = await officialBaseline();
  const syntheticOfficialOverLimit = clone(syntheticOfficial);
  (syntheticOfficialOverLimit["terms"] as Record<string, unknown>)[
    "perCallLimit"
  ] = "0.10";
  const userPage = makePage(1, [makeRecord("user-page-event")]);
  userPage["dataOrigin"] = "user_provided_redacted";
  const syntheticVsUser = await reconcile({
    official: syntheticOfficialOverLimit,
    activityPages: [userPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(syntheticVsUser);
  assert.equal(syntheticVsUser.conclusion, "indeterminate");
  assert.equal(syntheticVsUser.report.dataOrigin, "derived");
  assert.ok(hasRule(syntheticVsUser, RECONCILE_RULE_IDS.sourceIssue));
  assert.equal(
    hasRule(syntheticVsUser, RECONCILE_RULE_IDS.perCallLimit),
    false,
  );

  const userOfficial = clone(syntheticOfficial);
  userOfficial["dataOrigin"] = "user_provided_redacted";
  const syntheticPage = makePage(1, [makeRecord("synthetic-page-event")]);
  const userVsSynthetic = await reconcile({
    official: userOfficial,
    activityPages: [syntheticPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(userVsSynthetic);
  assert.equal(userVsSynthetic.conclusion, "indeterminate");
  assert.ok(hasRule(userVsSynthetic, RECONCILE_RULE_IDS.sourceIssue));

  const mixedOfficial = clone(syntheticOfficial);
  (mixedOfficial["terms"] as Record<string, unknown>)["perCallLimit"] =
    "0.20";
  (mixedOfficial["terms"] as Record<string, unknown>)["totalLimit"] = "0.20";
  const trustedSyntheticPage = makePage(1, [makeRecord("mixed-synthetic")]);
  const isolatedUserPage = makePage(2, [makeRecord("mixed-user")]);
  isolatedUserPage["dataOrigin"] = "user_provided_redacted";
  const mixed = await reconcile({
    official: mixedOfficial,
    activityPages: [trustedSyntheticPage, isolatedUserPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(mixed);
  assert.equal(mixed.conclusion, "indeterminate");
  assert.ok(hasRule(mixed, RECONCILE_RULE_IDS.sourceIssue));
  assert.equal(
    mixed.report.findings.some(
      (finding) =>
        finding.ruleId === RECONCILE_RULE_IDS.totalLimit &&
        finding.severity === "error",
    ),
    false,
  );

  const matchingUserPage = makePage(1, [makeRecord("matching-user")]);
  matchingUserPage["dataOrigin"] = "user_provided_redacted";
  const matching = await reconcile({
    official: userOfficial,
    activityPages: [matchingUserPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(matching);
  assert.equal(matching.conclusion, "no_discrepancy_in_covered_fields");
  assert.equal(matching.report.dataOrigin, "user_provided_redacted");
  assert.equal(hasRule(matching, RECONCILE_RULE_IDS.sourceIssue), false);
});

test("coverage declaration mixing and missing nextCursor are indeterminate", async () => {
  const official = await officialBaseline();
  const completePage = makePage(1, [makeRecord("mix-scope-1")], {
    declaredScope: "declared_complete_by_provider",
    totalRecords: 2,
    hasNextPage: true,
    nextCursor: "next",
  });
  const subsetPage = makePage(2, [makeRecord("mix-scope-2")], {
    declaredScope: "subset",
    totalRecords: 2,
    hasNextPage: false,
  });
  const mixedScope = await reconcile({
    official,
    activityPages: [completePage, subsetPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(mixedScope);
  assert.equal(mixedScope.conclusion, "indeterminate");
  assert.ok(hasRule(mixedScope, RECONCILE_RULE_IDS.coverageClaimUnsupported));

  const missingCursorPage = makePage(1, [makeRecord("cursor-missing")], {
    hasNextPage: true,
  });
  const missingCursor = await reconcile({
    official,
    activityPages: [missingCursorPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(missingCursor);
  assert.equal(missingCursor.conclusion, "indeterminate");
  assert.ok(hasRule(missingCursor, RECONCILE_RULE_IDS.coverageClaimUnsupported));
  assert.ok(
    missingCursor.report.coverage.limitations.some((entry) =>
      entry.includes("without a nextCursor"),
    ),
  );
});

test("unknown declared scope cannot pass and still yields to trusted discrepancies", async () => {
  const official = await officialBaseline();
  const unknownPage = makePage(1, [makeRecord("unknown-scope-a")], {
    declaredScope: "unknown",
  });
  const subsetPage = makePage(2, [makeRecord("unknown-scope-b")], {
    declaredScope: "subset",
  });
  const output = await reconcile({
    official,
    activityPages: [unknownPage, subsetPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(output);
  assert.equal(output.conclusion, "indeterminate");
  assert.equal(output.exitCode, 3);
  assert.ok(hasRule(output, RECONCILE_RULE_IDS.coverageClaimUnsupported));

  const unknownComplete = makePage(1, [makeRecord("unknown-complete-a")], {
    declaredScope: "unknown",
  });
  const completePage = makePage(2, [makeRecord("unknown-complete-b")], {
    declaredScope: "declared_complete_by_provider",
    totalRecords: 2,
    hasNextPage: false,
  });
  const unknownCompleteOutput = await reconcile({
    official,
    activityPages: [unknownComplete, completePage],
    scope: defaultScope(),
  });
  assert.equal(unknownCompleteOutput.conclusion, "indeterminate");
  assert.ok(
    hasRule(
      unknownCompleteOutput,
      RECONCILE_RULE_IDS.coverageClaimUnsupported,
    ),
  );

  const overLimitOfficial = await officialBaseline();
  (overLimitOfficial["terms"] as Record<string, unknown>)["perCallLimit"] =
    "0.10";
  const trustedOver = makePage(2, [makeRecord("trusted-over")]);
  const priority = await reconcile({
    official: overLimitOfficial,
    activityPages: [unknownPage, trustedOver],
    scope: defaultScope(),
  });
  assert.equal(priority.conclusion, "discrepancy_detected");
  assert.equal(priority.exitCode, 1);
  assert.ok(hasRule(priority, RECONCILE_RULE_IDS.perCallLimit));
  assert.ok(hasRule(priority, RECONCILE_RULE_IDS.coverageClaimUnsupported));
});

test("coverage metadata defects are detected and never pass", async () => {
  const official = await officialBaseline();

  const missingPage = makePage(
    1,
    [makeRecord("page-1-event-1"), makeRecord("page-1-event-2")],
    {
      declaredScope: "declared_complete_by_provider",
      totalRecords: 4,
      hasNextPage: true,
      nextCursor: "next",
    },
  );
  const page3 = makePage(
    3,
    [makeRecord("page-3-event-1"), makeRecord("page-3-event-2")],
    {
      declaredScope: "declared_complete_by_provider",
      totalRecords: 4,
      hasNextPage: false,
    },
  );
  const missing = await reconcile({
    official,
    activityPages: [missingPage, page3],
    scope: defaultScope(),
  });
  await assertSchemaValid(missing);
  assert.equal(missing.conclusion, "indeterminate");
  assert.ok(hasRule(missing, RECONCILE_RULE_IDS.missingPage));

  const truncatedPage = makePage(1, [makeRecord("truncated-event")], {
    truncated: true,
  });
  const truncated = await reconcile({
    official,
    activityPages: [truncatedPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(truncated);
  assert.equal(truncated.conclusion, "indeterminate");
  assert.ok(hasRule(truncated, RECONCILE_RULE_IDS.coverageClaimUnsupported));

  const countMismatch = makePage(1, [makeRecord("count-event")], {
    recordsOnPage: 2,
  });
  const count = await reconcile({
    official,
    activityPages: [countMismatch],
    scope: defaultScope(),
  });
  await assertSchemaValid(count);
  assert.equal(count.conclusion, "indeterminate");
  assert.ok(hasRule(count, RECONCILE_RULE_IDS.recordCountMismatch));

  const page1 = makePage(1, [makeRecord("total-event-1")], {
    totalRecords: 4,
  });
  const page2 = makePage(2, [makeRecord("total-event-2")], {
    totalRecords: 5,
  });
  const totalChanged = await reconcile({
    official,
    activityPages: [page1, page2],
    scope: defaultScope(),
  });
  await assertSchemaValid(totalChanged);
  assert.equal(totalChanged.conclusion, "indeterminate");
  assert.ok(hasRule(totalChanged, RECONCILE_RULE_IDS.totalRecordsInconsistent));

  const unknownScopePage = makePage(1, [makeRecord("unknown-scope-event")], {
    declaredScope: "unknown",
  });
  const unknownScope = await reconcile({
    official,
    activityPages: [unknownScopePage],
    scope: defaultScope(),
  });
  await assertSchemaValid(unknownScope);
  assert.equal(unknownScope.conclusion, "indeterminate");
  assert.ok(hasRule(unknownScope, RECONCILE_RULE_IDS.coverageClaimUnsupported));
});

test("complete provider claim is distinguished from actual subset scope", async () => {
  const completePage = makePage(
    1,
    [makeRecord("complete-1"), makeRecord("complete-2")],
    {
      declaredScope: "declared_complete_by_provider",
      totalRecords: 2,
      hasNextPage: false,
      truncated: false,
    },
  );
  const output = await reconcile({
    official: await officialBaseline(),
    activityPages: [completePage],
    scope: defaultScope(),
  });
  await assertSchemaValid(output);
  assert.equal(output.report.coverage.providerCoverageClaim, "complete");
  assert.equal(output.report.coverage.scope, "subset");
  assert.equal(output.conclusion, "no_discrepancy_in_covered_fields");
  assert.ok(
    output.report.coverage.limitations.some((entry) =>
      entry.includes("does not verify account-wide completeness"),
    ),
  );
});

test("out-of-order pages are reported without losing the covered result", async () => {
  const page1 = makePage(1, [makeRecord("order-1")], { totalRecords: 2 });
  const page2 = makePage(2, [makeRecord("order-2")], { totalRecords: 2 });
  const output = await reconcile({
    official: await officialBaseline(),
    activityPages: [page2, page1],
    scope: defaultScope(),
  });
  await assertSchemaValid(output);
  assert.equal(output.conclusion, "no_discrepancy_in_covered_fields");
  assert.ok(hasRule(output, RECONCILE_RULE_IDS.pageOrder));
});

test("missing association and asset conversion evidence is indeterminate", async () => {
  const official = await officialBaseline();
  const page = await activityPage();

  const noScope = await reconcile({ official, activityPages: [page] });
  await assertSchemaValid(noScope);
  assert.equal(noScope.conclusion, "indeterminate");
  assert.ok(hasRule(noScope, RECONCILE_RULE_IDS.scopeAssociation));

  const badService = await reconcile({
    official,
    activityPages: [page],
    scope: { ...defaultScope(), serviceIds: ["other-service"] },
  });
  assert.equal(badService.conclusion, "indeterminate");
  assert.ok(hasRule(badService, RECONCILE_RULE_IDS.serviceAssociation));

  const badSession = await reconcile({
    official,
    activityPages: [page],
    scope: { ...defaultScope(), sessionIds: ["other-session"] },
  });
  assert.equal(badSession.conclusion, "indeterminate");
  assert.ok(hasRule(badSession, RECONCILE_RULE_IDS.sessionAssociation));

  const noBinding = await reconcile({
    official,
    activityPages: [page],
    scope: { ...defaultScope(), assetBindings: [] },
  });
  assert.equal(noBinding.conclusion, "indeterminate");
  assert.ok(hasRule(noBinding, RECONCILE_RULE_IDS.assetMismatch));

  const wrongBinding = await reconcile({
    official,
    activityPages: [page],
    scope: {
      ...defaultScope(),
      assetBindings: [
        {
          currency: "USDC",
          chain: "other-chain",
          assetId: "synthetic-usdc-6",
          decimals: 6,
        },
      ],
    },
  });
  assert.equal(wrongBinding.conclusion, "indeterminate");
  assert.ok(hasRule(wrongBinding, RECONCILE_RULE_IDS.assetMismatch));

  const wrongDecimals = await reconcile({
    official,
    activityPages: [page],
    scope: {
      ...defaultScope(),
      assetBindings: [
        {
          currency: "USDC",
          chain: "synthetic-chain",
          assetId: "synthetic-usdc-6",
          decimals: 18,
        },
      ],
    },
  });
  assert.equal(wrongDecimals.conclusion, "indeterminate");
  assert.ok(hasRule(wrongDecimals, RECONCILE_RULE_IDS.assetMismatch));
});

test("claim time window must be explicit and is not inferred from transcription time", async () => {
  const claim = await fixture("valid/approval-claim.json");
  const page = await activityPage();

  const missingWindow = await reconcile({
    claim,
    activityPages: [page],
    scope: defaultScope(),
  });
  await assertSchemaValid(missingWindow);
  assert.equal(missingWindow.conclusion, "indeterminate");
  assert.ok(hasRule(missingWindow, RECONCILE_RULE_IDS.timeWindow));

  const latePage = makePage(1, [
    makeRecord("claim-late", { occurredAt: "2026-12-17T02:30:00Z" }),
  ]);
  (latePage["source"] as Record<string, unknown>)["exportedAt"] =
    "2026-12-17T02:45:00Z";
  const outside = await reconcile({
    claim,
    activityPages: [latePage],
    scope: {
      ...defaultScope(),
      timeWindow: {
        from: "2026-12-17T01:00:00Z",
        to: "2026-12-17T02:00:00Z",
      },
    },
    asOf: "2026-12-17T03:00:00Z",
  });
  await assertSchemaValid(outside);
  assert.equal(outside.conclusion, "indeterminate");
  assert.equal(outside.exitCode, 3);
  assert.ok(hasRule(outside, RECONCILE_RULE_IDS.timeWindow));
  assert.ok(
    outside.report.findings.some(
      (finding) =>
        finding.ruleId === RECONCILE_RULE_IDS.timeWindow &&
        finding.severity === "warning" &&
        finding.expectedSource.evidencePath === "/scope/timeWindow",
    ),
  );
});

test("missing, unknown, or failed records are handled conservatively", async () => {
  const official = await officialBaseline();

  const emptyPage = makePage(1, [], { totalRecords: 0 });
  const empty = await reconcile({
    official,
    activityPages: [emptyPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(empty);
  assert.equal(empty.conclusion, "indeterminate");
  assert.ok(hasRule(empty, RECONCILE_RULE_IDS.recordStatus));

  const unknownPage = makePage(1, [
    makeRecord("unknown-status", { status: "unknown" }),
  ]);
  const unknown = await reconcile({
    official,
    activityPages: [unknownPage],
    scope: defaultScope(),
  });
  assert.equal(unknown.conclusion, "indeterminate");
  assert.ok(hasRule(unknown, RECONCILE_RULE_IDS.recordStatus));

  const failedPage = makePage(1, [
    makeRecord("failed-high", {
      status: "failed",
      amount: {
        atomicAmount: "999999999",
        asset: {
          chain: "synthetic-chain",
          assetId: "synthetic-usdc-6",
          decimals: 6,
          symbol: "USDC",
        },
      },
    }),
    makeRecord("observed-ok"),
  ]);
  const failed = await reconcile({
    official,
    activityPages: [failedPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(failed);
  assert.equal(failed.conclusion, "no_discrepancy_in_covered_fields");
  assert.ok(
    failed.report.limitations.some((entry) =>
      entry.includes("Failed activity records were excluded"),
    ),
  );
});

test("redaction and provider anomalies are reported conservatively", async () => {
  const official = await officialBaseline();
  const partialPage = await activityPage();
  (partialPage["source"] as Record<string, unknown>)["redaction"] = "partial";
  const partial = await reconcile({
    official,
    activityPages: [partialPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(partial);
  assert.equal(partial.conclusion, "no_discrepancy_in_covered_fields");
  assert.ok(
    partial.report.coverage.limitations.some((entry) =>
      entry.includes("partially redacted"),
    ),
  );

  const unknownRedaction = await activityPage();
  (unknownRedaction["source"] as Record<string, unknown>)["redaction"] =
    "unknown";
  const unknown = await reconcile({
    official,
    activityPages: [unknownRedaction],
    scope: defaultScope(),
  });
  assert.equal(unknown.conclusion, "indeterminate");
  assert.ok(hasRule(unknown, RECONCILE_RULE_IDS.sourceIssue));

  const providerA = makePage(1, [makeRecord("provider-a")], {
    declaredScope: "subset",
  });
  (providerA["source"] as Record<string, unknown>)["provider"] =
    "synthetic-provider-a";
  (providerA["source"] as Record<string, unknown>)["redaction"] = "none";
  const providerB = makePage(2, [makeRecord("provider-b")], {
    declaredScope: "subset",
  });
  (providerB["source"] as Record<string, unknown>)["provider"] =
    "synthetic-provider-b";
  (providerB["source"] as Record<string, unknown>)["redaction"] = "none";
  const providerMismatch = await reconcile({
    official,
    activityPages: [providerA, providerB],
    scope: defaultScope(),
  });
  assert.equal(providerMismatch.conclusion, "indeterminate");
  assert.ok(hasRule(providerMismatch, RECONCILE_RULE_IDS.sourceIssue));
});

test("unsupported baseline, policy, or activity input is unsupported_input", async () => {
  const invalidDraft = await fixture("invalid/draft-as-baseline.json");
  const draftOutput = await reconcile({
    official: invalidDraft,
    scope: defaultScope(),
  });
  await assertSchemaValid(draftOutput);
  assert.equal(draftOutput.conclusion, "unsupported_input");
  assert.equal(draftOutput.exitCode, 2);
  assert.equal(draftOutput.report.baselineType, "none");

  const invalidPage = await activityPage();
  invalidPage["schemaVersion"] = "kasp.activity.v2";
  const pageOutput = await reconcile({
    official: await officialBaseline(),
    activityPages: [invalidPage],
    scope: defaultScope(),
  });
  await assertSchemaValid(pageOutput);
  assert.equal(pageOutput.conclusion, "unsupported_input");
  assert.equal(pageOutput.exitCode, 2);

  const policyOutput = await reconcile({
    official: await officialBaseline(),
    policy: { kind: "policy" },
    scope: defaultScope(),
  });
  await assertSchemaValid(policyOutput);
  assert.equal(policyOutput.conclusion, "unsupported_input");
  assert.equal(policyOutput.exitCode, 2);

  const invalidAsOf = await reconcile({
    official: await officialBaseline(),
    scope: defaultScope(),
    asOf: "not-a-timestamp",
  });
  await assertSchemaValid(invalidAsOf);
  assert.equal(invalidAsOf.conclusion, "unsupported_input");
  assert.equal(invalidAsOf.exitCode, 2);
});

test("bounded findings preserve the conclusion and report omitted count", async () => {
  const official = await officialBaseline();
  (official["terms"] as Record<string, unknown>)["totalLimit"] = "100.00";
  const records: Record<string, unknown>[] = [];
  for (let index = 0; index < 80; index += 1) {
    const item = makeRecord(`duplicate-bounded-${index}`);
    records.push(item, clone(item));
  }
  const page = makePage(1, records, {
    recordsOnPage: records.length,
    totalRecords: records.length,
  });
  const output = await reconcile({
    official,
    activityPages: [page],
    scope: defaultScope(),
  });
  await assertSchemaValid(output);
  assert.equal(output.report.findings.length, 64);
  assert.equal(output.conclusion, "indeterminate");
  assert.ok(
    output.report.limitations.some((entry) =>
      entry.includes("Findings were truncated:"),
    ),
  );
  assert.ok(
    output.report.findings.every((finding) => finding.severity === "error"),
  );
});

test("serialized report is deterministic, schema-valid, immutable, and non-echoing", async () => {
  const official = await officialBaseline();
  const page = await activityPage();
  const provider = page["source"] as Record<string, unknown>;
  provider["provider"] = "SECRET-MARKER";
  const records = page["records"] as Record<string, unknown>[];
  records[0]!["serviceId"] = "PRIVATE-MARKER";
  const snapshot = structuredClone({ official, page });
  const first = await reconcile({
    official,
    activityPages: [page],
    scope: defaultScope(),
  });
  const second = await reconcile({
    official,
    activityPages: [page],
    scope: defaultScope(),
  });
  await assertSchemaValid(first);

  assert.equal(serializeReconcileJson(first), serializeReconcileJson(second));
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.deepEqual({ official, page }, snapshot);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.report), true);
  assert.equal(Object.isFrozen(first.report.findings), true);
  assert.equal(Object.isFrozen(first.report.coverage), true);
  const serialized = serializeReconcileJson(first);
  assert.equal(serialized.includes("SECRET-MARKER"), false);
  assert.equal(serialized.includes("PRIVATE-MARKER"), false);
  assert.equal(serialized.includes("synthetic-event-001"), false);

  assert.deepEqual(RECONCILE_EXIT_CODES, {
    no_discrepancy_in_covered_fields: 0,
    discrepancy_detected: 1,
    unsupported_input: 2,
    indeterminate: 3,
  });
  assert.equal(RECONCILE_EXIT_CODE_NAMES[0], "no_discrepancy_in_covered_fields");
  assert.equal(RECONCILE_EXIT_CODE_NAMES[1], "discrepancy_detected");
  assert.equal(RECONCILE_EXIT_CODE_NAMES[2], "unsupported_input");
  assert.equal(RECONCILE_EXIT_CODE_NAMES[3], "indeterminate");
  assert.equal(reconcileExitCode(first.conclusion), first.exitCode);
});

test("reconcile module has no network, shell, clock, randomness, or credential path", async () => {
  const sourceDir = join(packageRoot, "src", "reconcile");
  const sourceFiles = (await readdir(sourceDir)).filter((file) =>
    file.endsWith(".ts"),
  );
  assert.ok(sourceFiles.length >= 2);
  for (const file of sourceFiles) {
    const source = await readFile(join(sourceDir, file), "utf8");
    assert.doesNotMatch(
      source,
      /node:(?:child_process|http|https|net|tls|dns|fs)|from\s+["'](?:node:)?(?:child_process|http|https|net|tls|dns|fs)["']/u,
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
