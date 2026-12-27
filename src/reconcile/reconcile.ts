import { selectApprovalBaseline } from "../baseline/select.js";
import type {
  BaselineDecision,
  BaselineDocumentDataOrigin,
  BaselineEvaluationInput,
  BaselineType,
} from "../baseline/types.js";
import { parseStrictUtcTimestamp } from "../baseline/time.js";
import {
  assertAsset,
  assertCurrency,
  compareDecimals,
  isSameAsset,
  MoneyError,
  parseAtomicAmount,
  parseDecimal,
} from "../money.js";
import type { ConstraintClass } from "../rules/types.js";
import { PROJECT_VERSION } from "../version.js";
import {
  RECONCILE_EXIT_CODES,
  RECONCILE_EXIT_CODE_NAMES,
  RECONCILE_RULE_IDS,
  RECONCILE_RULE_SET_VERSION,
  type KaspReconcileReport,
  type ReconcileAssetBinding,
  type ReconcileConclusion,
  type ReconcileCoverageReport,
  type ReconcileExitCode,
  type ReconcileFindingReport,
  type ReconcileInput,
  type ReconcileOutput,
  type ReconcileScopeEvidence,
  type ReconcileSourceRef,
  type ReconcileTimeWindow,
} from "./types.js";

const MAX_PAGES = 32;
const MAX_RECORDS = 1000;
const MAX_SCOPE_IDS = 64;
const MAX_ASSET_BINDINGS = 32;
const MAX_FINDINGS = 64;
const MAX_LIMITATIONS = 32;
const MAX_MESSAGE_LENGTH = 512;
const MAX_LIMITATION_LENGTH = 256;
const FALLBACK_GENERATED_AT = "1970-01-01T00:00:00.000Z";
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const TARGET_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/u;
const DATA_ORIGINS: readonly BaselineDocumentDataOrigin[] = Object.freeze([
  "synthetic",
  "public_source",
  "user_provided_redacted",
  "derived",
  "unknown",
]);

type FindingCategory = "unsupported" | "discrepancy" | "indeterminate" | "info";

interface InternalFinding {
  readonly report: ReconcileFindingReport;
  readonly category: FindingCategory;
}

interface ValidPage {
  readonly inputIndex: number;
  readonly pageNumber: number;
  readonly records: readonly Record<string, unknown>[];
  readonly coverage: Record<string, unknown>;
  readonly source: Record<string, unknown>;
  readonly dataOrigin: BaselineDocumentDataOrigin;
  readonly exportedAtMs: number | undefined;
}

interface UniqueRecord {
  readonly page: ValidPage;
  readonly record: Record<string, unknown>;
  readonly recordIndex: number;
}

interface RecordGroup {
  readonly recordId: string;
  readonly representative: UniqueRecord;
  readonly conflict: boolean;
  readonly occurredAtMs: number;
}

interface ParsedTimeWindow {
  readonly fromMs: number;
  readonly toMs: number;
  readonly inclusiveEnd: boolean;
  readonly expectedSourceId: string;
  readonly expectedPath: string;
}

interface ParsedScope {
  readonly targetVersion: string;
  readonly serviceIds: ReadonlySet<string>;
  readonly sessionIds: ReadonlySet<string>;
  readonly assetBindings: readonly ReconcileAssetBinding[];
  readonly timeWindow: ParsedTimeWindow | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareStrings(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function uniqueSorted(values: readonly string[], maxLength: number): string[] {
  const unique = [
    ...new Set(
      values
        .map((value) => value.trim())
        .filter((value) => value.length > 0)
        .map((value) => value.slice(0, maxLength)),
    ),
  ];
  return unique.sort(compareStrings);
}

function finalizeLimitations(
  required: readonly string[],
  optional: readonly string[],
): readonly string[] {
  const requiredUnique = uniqueSorted(required, MAX_LIMITATION_LENGTH).slice(
    0,
    MAX_LIMITATIONS,
  );
  const room = Math.max(0, MAX_LIMITATIONS - requiredUnique.length);
  const optionalUnique = uniqueSorted(optional, MAX_LIMITATION_LENGTH).slice(
    0,
    room,
  );
  return Object.freeze(
    [...new Set([...requiredUnique, ...optionalUnique])]
      .sort(compareStrings)
      .slice(0, MAX_LIMITATIONS),
  );
}

function ref(sourceId: string, evidencePath: string): ReconcileSourceRef {
  return Object.freeze({ sourceId, evidencePath });
}

function pageSourceId(page: ValidPage): string {
  // Page numbers are source semantics; input indexes change under harmless
  // pagination reordering and must not make evidence references drift.
  return `activity-page-${page.pageNumber}`;
}

function validDataOrigin(value: unknown): BaselineDocumentDataOrigin {
  return typeof value === "string" &&
    DATA_ORIGINS.includes(value as BaselineDocumentDataOrigin)
    ? (value as BaselineDocumentDataOrigin)
    : "unknown";
}

function originClass(
  origin: BaselineDocumentDataOrigin,
): "synthetic" | "non_synthetic" | "unknown" {
  if (origin === "unknown") return "unknown";
  return origin === "synthetic" ? "synthetic" : "non_synthetic";
}

function originsCompatible(
  left: BaselineDocumentDataOrigin,
  right: BaselineDocumentDataOrigin,
): boolean {
  if (left === "unknown" || right === "unknown") {
    return false;
  }
  return originClass(left) === originClass(right);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort(compareStrings);
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  const serialized = JSON.stringify(value);
  return serialized === undefined ? "null" : serialized;
}

function formatAtomicDecimal(atomicAmount: string, decimals: number): string {
  const digits = BigInt(atomicAmount).toString();
  if (decimals === 0) {
    return digits;
  }
  const padded = digits.padStart(decimals + 1, "0");
  return `${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`;
}

function exceedsTotalLimit(
  amounts: readonly string[],
  totalLimit: string,
): boolean {
  const limit = parseDecimal(totalLimit);
  const parsed = amounts.map(parseDecimal);
  const scale = Math.max(
    limit.scale,
    ...parsed.map((item) => item.scale),
  );
  let sum = 0n;
  for (const item of parsed) {
    sum += item.coefficient * BigInt(10) ** BigInt(scale - item.scale);
  }
  const limitCoefficient =
    limit.coefficient * BigInt(10) ** BigInt(scale - limit.scale);
  return sum > limitCoefficient;
}

function validIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value);
}

function parseScope(
  scope: ReconcileScopeEvidence,
  expectedTargetVersion: string,
  currency: string,
  asOfMs: number,
): { readonly ok: true; readonly scope: ParsedScope } | {
  readonly ok: false;
  readonly reason:
    | "shape"
    | "target"
    | "binding"
    | "time_invalid"
    | "time_future";
} {
  if (
    !isRecord(scope) ||
    typeof scope.targetVersion !== "string" ||
    !TARGET_VERSION_PATTERN.test(scope.targetVersion) ||
    !Array.isArray(scope.serviceIds) ||
    !Array.isArray(scope.sessionIds) ||
    !Array.isArray(scope.assetBindings)
  ) {
    return { ok: false, reason: "shape" };
  }
  if (
    scope.serviceIds.length > MAX_SCOPE_IDS ||
    scope.sessionIds.length > MAX_SCOPE_IDS ||
    scope.assetBindings.length > MAX_ASSET_BINDINGS
  ) {
    return { ok: false, reason: "shape" };
  }
  if (
    scope.serviceIds.some((id) => !validIdentifier(id)) ||
    scope.sessionIds.some((id) => !validIdentifier(id))
  ) {
    return { ok: false, reason: "shape" };
  }
  const serviceIds = new Set(scope.serviceIds as readonly string[]);
  const sessionIds = new Set(scope.sessionIds as readonly string[]);
  if (
    scope.targetVersion !== expectedTargetVersion ||
    serviceIds.size === 0 ||
    sessionIds.size === 0
  ) {
    return { ok: false, reason: "target" };
  }
  const assetBindings: ReconcileAssetBinding[] = [];
  for (const rawBinding of scope.assetBindings) {
    if (
      !isRecord(rawBinding) ||
      typeof rawBinding["currency"] !== "string" ||
      typeof rawBinding["chain"] !== "string" ||
      typeof rawBinding["assetId"] !== "string" ||
      typeof rawBinding["decimals"] !== "number"
    ) {
      return { ok: false, reason: "shape" };
    }
    try {
      assertCurrency(rawBinding["currency"]);
      assertAsset({
        chain: rawBinding["chain"],
        assetId: rawBinding["assetId"],
        decimals: rawBinding["decimals"],
      });
    } catch (error) {
      if (error instanceof MoneyError) {
        return { ok: false, reason: "shape" };
      }
      throw error;
    }
    assetBindings.push(
      Object.freeze({
        currency: rawBinding["currency"],
        chain: rawBinding["chain"],
        assetId: rawBinding["assetId"],
        decimals: rawBinding["decimals"],
      }),
    );
  }
  if (
    assetBindings.filter((binding) => binding.currency === currency).length > 1
  ) {
    return { ok: false, reason: "binding" };
  }
  let timeWindow: ParsedTimeWindow | undefined;
  const rawWindow = scope.timeWindow;
  if (rawWindow !== undefined) {
    if (
      !isRecord(rawWindow) ||
      typeof rawWindow["from"] !== "string" ||
      typeof rawWindow["to"] !== "string"
    ) {
      return { ok: false, reason: "shape" };
    }
    const fromMs = parseStrictUtcTimestamp(rawWindow["from"]);
    const toMs = parseStrictUtcTimestamp(rawWindow["to"]);
    if (fromMs === undefined || toMs === undefined || fromMs > toMs) {
      return { ok: false, reason: "time_invalid" };
    }
    if (toMs > asOfMs) {
      return { ok: false, reason: "time_future" };
    }
    timeWindow = Object.freeze({
      fromMs,
      toMs,
      inclusiveEnd: true,
      expectedSourceId: "scope-evidence",
      expectedPath: "/scope/timeWindow",
    });
  }
  return {
    ok: true,
    scope: Object.freeze({
      targetVersion: scope.targetVersion,
      serviceIds,
      sessionIds,
      assetBindings: Object.freeze(assetBindings),
      timeWindow,
    }),
  };
}

function pageHasNextPage(page: ValidPage): boolean {
  return page.coverage["hasNextPage"] === true;
}

function pageIsTruncated(page: ValidPage): boolean {
  return page.coverage["truncated"] === true;
}

function pageDeclaredScope(page: ValidPage): string {
  const value = page.coverage["declaredScope"];
  return typeof value === "string" ? value : "unknown";
}

function pageTotalRecords(page: ValidPage): number | undefined {
  const value = page.coverage["totalRecords"];
  return typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : undefined;
}

/**
 * Offline, deterministic reconciliation of supplied activity pages against the
 * D7 baseline decision. Pure function: no I/O, clock, network, or shell access.
 */
export function reconcileActivity(input: ReconcileInput): ReconcileOutput {
  const record: Record<string, unknown> = isRecord(input)
    ? (input as unknown as Record<string, unknown>)
    : {};
  const schema = isRecord(record["schema"])
    ? (record["schema"] as { validate?: unknown })
    : undefined;
  const schemaValid =
    schema !== undefined && typeof schema.validate === "function";

  const baseline = selectApprovalBaseline(input as BaselineEvaluationInput);
  const findings: InternalFinding[] = [];
  const coverageLimitations: string[] = [];
  const reportLimitations: string[] = [];
  let hasUnsupported = false;
  let hasDiscrepancy = false;
  let hasIndeterminate = false;

  const addFinding = (
    ruleId: string,
    severity: ReconcileFindingReport["severity"],
    category: FindingCategory,
    expectedSourceId: string,
    expectedPath: string,
    actualSourceId: string,
    actualPath: string,
    message: string,
  ): void => {
    if (category === "unsupported") hasUnsupported = true;
    if (category === "discrepancy") hasDiscrepancy = true;
    if (category === "indeterminate") hasIndeterminate = true;
    findings.push(
      Object.freeze({
        category,
        report: Object.freeze({
          ruleId,
          severity,
          constraintClass: "local_only" as ConstraintClass,
          expectedSource: ref(expectedSourceId, expectedPath),
          actualSource: ref(actualSourceId, actualPath),
          message: message.slice(0, MAX_MESSAGE_LENGTH),
        }),
      }),
    );
  };

  if (!schemaValid) {
    addFinding(
      RECONCILE_RULE_IDS.inputUnsupported,
      "error",
      "unsupported",
      "schema",
      "/schema",
      "activity",
      "/activityPages",
      "Schema validator is missing or invalid.",
    );
  }

  if (baseline.asOf === null) {
    reportLimitations.push(
      "The explicit asOf timestamp was invalid; generatedAt uses a fixed epoch sentinel.",
    );
  }
  const asOfMs =
    baseline.asOf === null ? undefined : parseStrictUtcTimestamp(baseline.asOf);
  const generatedAt = baseline.asOf ?? FALLBACK_GENERATED_AT;

  if (baseline.status === "unsupported_input") {
    addFinding(
      RECONCILE_RULE_IDS.baselineUnavailable,
      "error",
      "unsupported",
      "baseline",
      "/baseline",
      "activity",
      "/activityPages",
      "Baseline input is unsupported or invalid.",
    );
  } else if (baseline.status === "indeterminate") {
    addFinding(
      RECONCILE_RULE_IDS.baselineUnavailable,
      "warning",
      "indeterminate",
      "baseline",
      "/baseline",
      "activity",
      "/activityPages",
      "No usable approval baseline was selected.",
    );
  }
  const baselineType: BaselineType = baseline.baselineType;

  if (record["policy"] !== undefined) {
    if (
      !schemaValid ||
      !isRecord(record["policy"]) ||
      record["policy"]["kind"] !== "policy" ||
      record["policy"]["schemaVersion"] !== "kasp.policy.v1" ||
      !(schema as { validate: (value: unknown) => { valid: boolean } }).validate(
        record["policy"],
      ).valid
    ) {
      addFinding(
        RECONCILE_RULE_IDS.policySeparation,
        "error",
        "unsupported",
        "policy",
        "/policy",
        "policy",
        "/policy",
        "Policy document is unsupported or invalid and cannot substitute for a baseline.",
      );
    } else {
      reportLimitations.push(
        "A user policy document was provided; it was not substituted for an approval baseline.",
      );
    }
  }

  const rawPages = record["activityPages"];
  const pagesProvided = Array.isArray(rawPages)
    ? Math.min(rawPages.length, MAX_PAGES)
    : 0;
  if (!Array.isArray(rawPages)) {
    addFinding(
      RECONCILE_RULE_IDS.inputUnsupported,
      "error",
      "unsupported",
      "activity",
      "/activityPages",
      "activity",
      "/activityPages",
      "Activity pages must be a bounded array.",
    );
  } else if (rawPages.length > MAX_PAGES) {
    addFinding(
      RECONCILE_RULE_IDS.inputUnsupported,
      "error",
      "unsupported",
      "activity",
      "/activityPages",
      "activity",
      "/activityPages",
      "Activity page count exceeds the bounded limit.",
    );
  }
  const pageInputs = Array.isArray(rawPages)
    ? rawPages.slice(0, MAX_PAGES)
    : [];

  const validPages: ValidPage[] = [];
  if (schemaValid) {
    for (let index = 0; index < pageInputs.length; index += 1) {
      const rawPage = pageInputs[index];
      const validation = (
        schema as { validate: (value: unknown) => { valid: boolean } }
      ).validate(rawPage);
      if (
        !validation.valid ||
        !isRecord(rawPage) ||
        rawPage["kind"] !== "activity_page" ||
        rawPage["schemaVersion"] !== "kasp.activity.v1"
      ) {
        addFinding(
          RECONCILE_RULE_IDS.inputUnsupported,
          "error",
          "unsupported",
          "activity",
          "/activityPages",
          `activity-page-${index + 1}`,
          "/",
          "Activity page schema or version is unsupported.",
        );
        continue;
      }
      const coverage = rawPage["coverage"];
      const source = rawPage["source"];
      const records = rawPage["records"];
      if (
        !isRecord(coverage) ||
        !isRecord(source) ||
        !Array.isArray(records) ||
        typeof coverage["pageNumber"] !== "number" ||
        !Number.isSafeInteger(coverage["pageNumber"]) ||
        coverage["pageNumber"] < 1
      ) {
        addFinding(
          RECONCILE_RULE_IDS.inputUnsupported,
          "error",
          "unsupported",
          "activity",
          "/activityPages",
          `activity-page-${index + 1}`,
          "/",
          "Activity page structure is unsupported.",
        );
        continue;
      }
      validPages.push(
        Object.freeze({
          inputIndex: index,
          pageNumber: coverage["pageNumber"],
          records: records as readonly Record<string, unknown>[],
          coverage,
          source,
          dataOrigin: validDataOrigin(rawPage["dataOrigin"]),
          exportedAtMs: parseStrictUtcTimestamp(source["exportedAt"]),
        }),
      );
    }
  }

  // Page order is normalized deterministically and reported when it differs.
  const inputPageNumbers = validPages.map((page) => page.pageNumber);
  const sortedPageNumbers = [...inputPageNumbers].sort((a, b) => a - b);
  if (inputPageNumbers.some((value, index) => value !== sortedPageNumbers[index])) {
    coverageLimitations.push(
      "Activity pages were supplied out of page-number order; they were sorted for examination.",
    );
    addFinding(
      RECONCILE_RULE_IDS.pageOrder,
      "warning",
      "info",
      "activity-page",
      "/coverage/pageNumber",
      "activity-page",
      "/coverage/pageNumber",
      "Activity pages were supplied out of page-number order.",
    );
  }
  const orderedPages = [...validPages].sort((left, right) => {
    const pageComparison = left.pageNumber - right.pageNumber;
    return pageComparison !== 0
      ? pageComparison
      : left.inputIndex - right.inputIndex;
  });

  // Provenance isolation: synthetic and non-synthetic sources are never
  // corroborated or accumulated across the boundary.
  const pageOriginClasses = new Set(
    orderedPages.map((page) => originClass(page.dataOrigin)),
  );
  const mixedPageOrigins =
    pageOriginClasses.has("synthetic") &&
    pageOriginClasses.has("non_synthetic");
  if (mixedPageOrigins) {
    hasIndeterminate = true;
    coverageLimitations.push(
      "Synthetic and non-synthetic activity pages were mixed and were not accumulated across sources.",
    );
    addFinding(
      RECONCILE_RULE_IDS.sourceIssue,
      "error",
      "indeterminate",
      "activity-page",
      "/dataOrigin",
      "activity-page",
      "/dataOrigin",
      "Synthetic and non-synthetic activity pages cannot be mixed or accumulated.",
    );
  }
  const trustedPages = new Set<ValidPage>();
  if (baseline.selected !== null) {
    for (const page of orderedPages) {
      if (originsCompatible(baseline.dataOrigin, page.dataOrigin)) {
        trustedPages.add(page);
      } else {
        hasIndeterminate = true;
        coverageLimitations.push(
          "Activity pages with provenance incompatible with the baseline were isolated and not accumulated.",
        );
        addFinding(
          RECONCILE_RULE_IDS.sourceIssue,
          "error",
          "indeterminate",
          "baseline",
          "/dataOrigin",
          pageSourceId(page),
          "/dataOrigin",
          "Activity page provenance is incompatible with the baseline and was isolated.",
        );
      }
    }
  }

  const pageCounts = new Map<number, number>();
  for (const page of orderedPages) {
    pageCounts.set(page.pageNumber, (pageCounts.get(page.pageNumber) ?? 0) + 1);
  }
  if ([...pageCounts.values()].some((count) => count > 1)) {
    coverageLimitations.push(
      "Duplicate page numbers were supplied and were not counted as additional pages.",
    );
    addFinding(
      RECONCILE_RULE_IDS.duplicatePage,
      "error",
      "indeterminate",
      "activity-page",
      "/coverage/pageNumber",
      "activity-page",
      "/coverage/pageNumber",
      "Duplicate activity page numbers were supplied.",
    );
  }

  const declaredScopes = new Set<string>();
  const providers = new Set<string>();
  const redactions = new Set<string>();
  let exportedTimeInvalid = false;
  let exportedTimeFuture = false;
  let hasUnknownDeclaredScope = false;

  for (const page of orderedPages) {
    const declaredScope = pageDeclaredScope(page);
    declaredScopes.add(declaredScope);
    if (declaredScope === "unknown") {
      hasUnknownDeclaredScope = true;
    }
    if (typeof page.coverage["recordsOnPage"] !== "number" ||
        page.coverage["recordsOnPage"] !== page.records.length) {
      coverageLimitations.push(
        "At least one page record count does not match its declared recordsOnPage.",
      );
      addFinding(
        RECONCILE_RULE_IDS.recordCountMismatch,
        "error",
        "indeterminate",
        "activity-page",
        "/coverage/recordsOnPage",
        pageSourceId(page),
        "/coverage/recordsOnPage",
        "Page record count does not match recordsOnPage.",
      );
    }
    if (typeof page.source["provider"] === "string") {
      providers.add(page.source["provider"]);
    }
    if (typeof page.source["redaction"] === "string") {
      redactions.add(page.source["redaction"]);
    }
    if (page.exportedAtMs === undefined) {
      exportedTimeInvalid = true;
    } else if (asOfMs !== undefined && page.exportedAtMs > asOfMs) {
      exportedTimeFuture = true;
    }
    if (pageHasNextPage(page)) {
      const cursor = page.coverage["nextCursor"];
      if (typeof cursor !== "string" || cursor.length === 0) {
        coverageLimitations.push(
          "A page indicates a next page without a nextCursor.",
        );
        addFinding(
          RECONCILE_RULE_IDS.coverageClaimUnsupported,
          "warning",
          "indeterminate",
          "activity-page",
          "/coverage/nextCursor",
          pageSourceId(page),
          "/coverage/nextCursor",
          "A page indicates a next page without a nextCursor.",
        );
      }
    }
  }

  if (providers.size > 1) {
    coverageLimitations.push("Activity pages report different providers.");
    addFinding(
      RECONCILE_RULE_IDS.sourceIssue,
      "warning",
      "indeterminate",
      "activity-page",
      "/source/provider",
      "activity-page",
      "/source/provider",
      "Activity pages report different providers.",
    );
  }
  if (redactions.has("unknown")) {
    coverageLimitations.push("Activity page redaction state is unknown.");
    addFinding(
      RECONCILE_RULE_IDS.sourceIssue,
      "warning",
      "indeterminate",
      "activity-page",
      "/source/redaction",
      "activity-page",
      "/source/redaction",
      "Activity page redaction state is unknown.",
    );
  }
  if (redactions.has("partial")) {
    coverageLimitations.push(
      "Activity pages are marked partially redacted; only visible fields were examined.",
    );
  }
  if (exportedTimeInvalid) {
    addFinding(
      RECONCILE_RULE_IDS.sourceIssue,
      "error",
      "unsupported",
      "activity-page",
      "/source/exportedAt",
      "activity-page",
      "/source/exportedAt",
      "An activity page export timestamp is invalid.",
    );
  }
  if (exportedTimeFuture) {
    coverageLimitations.push(
      "An activity page export time is later than the analysis time.",
    );
    addFinding(
      RECONCILE_RULE_IDS.sourceIssue,
      "warning",
      "indeterminate",
      "activity-page",
      "/source/exportedAt",
      "activity-page",
      "/source/exportedAt",
      "An activity page export time is later than the analysis time.",
    );
  }

  const declaredComplete =
    orderedPages.length > 0 &&
    orderedPages.every(
      (page) => pageDeclaredScope(page) === "declared_complete_by_provider",
    );
  const declaredSubset = orderedPages.some((page) => {
    const scope = pageDeclaredScope(page);
    return scope === "subset" || scope === "declared_complete_by_provider";
  });
  const providerCoverageClaim: ReconcileCoverageReport["providerCoverageClaim"] =
    declaredComplete ? "complete" : declaredSubset ? "subset" : "none";
  if (
    declaredScopes.has("declared_complete_by_provider") &&
    declaredScopes.has("subset")
  ) {
    coverageLimitations.push(
      "Provider coverage declarations are mixed; treated as a subset.",
    );
    addFinding(
      RECONCILE_RULE_IDS.coverageClaimUnsupported,
      "warning",
      "indeterminate",
      "activity-page",
      "/coverage/declaredScope",
      "activity-page",
      "/coverage/declaredScope",
      "Provider coverage declarations are mixed.",
    );
  }
  if (hasUnknownDeclaredScope) {
    hasIndeterminate = true;
    coverageLimitations.push("Provider coverage scope is unknown.");
    addFinding(
      RECONCILE_RULE_IDS.coverageClaimUnsupported,
      "warning",
      "indeterminate",
      "activity-page",
      "/coverage/declaredScope",
      "activity-page",
      "/coverage/declaredScope",
      "Provider coverage scope is unknown.",
    );
  }
  if (providerCoverageClaim === "complete") {
    const uniquePageNumbers = [...new Set(orderedPages.map((p) => p.pageNumber))];
    const maxPage = Math.max(...uniquePageNumbers);
    const contiguous =
      uniquePageNumbers.length === maxPage &&
      uniquePageNumbers.every((pageNumber, index) => pageNumber === index + 1);
    if (!contiguous) {
      coverageLimitations.push(
        "Required page numbers are missing for the provider's declared complete scope.",
      );
      addFinding(
        RECONCILE_RULE_IDS.missingPage,
        "error",
        "indeterminate",
        "activity-page",
        "/coverage/pageNumber",
        "activity-page",
        "/coverage/pageNumber",
        "Required page numbers are missing for the declared complete scope.",
      );
    }
    const lastPage = orderedPages[orderedPages.length - 1];
    if (lastPage !== undefined && pageHasNextPage(lastPage)) {
      coverageLimitations.push(
        "The final page indicates a next page, so complete coverage is not supported.",
      );
      addFinding(
        RECONCILE_RULE_IDS.coverageClaimUnsupported,
        "warning",
        "indeterminate",
        "activity-page",
        "/coverage/hasNextPage",
        pageSourceId(lastPage),
        "/coverage/hasNextPage",
        "The final page indicates a next page.",
      );
    }
    for (let index = 0; index < orderedPages.length - 1; index += 1) {
      const page = orderedPages[index];
      if (page !== undefined && !pageHasNextPage(page)) {
        coverageLimitations.push(
          "Pagination flags are inconsistent with provided page numbers.",
        );
        addFinding(
          RECONCILE_RULE_IDS.coverageClaimUnsupported,
          "warning",
          "indeterminate",
          "activity-page",
          "/coverage/hasNextPage",
          pageSourceId(page),
          "/coverage/hasNextPage",
          "Pagination flags are inconsistent with provided page numbers.",
        );
      }
    }
    const totals = orderedPages.map(pageTotalRecords);
    if (totals.some((total) => total === undefined)) {
      coverageLimitations.push(
        "Declared totalRecords is missing for a complete coverage claim.",
      );
      addFinding(
        RECONCILE_RULE_IDS.totalRecordsInconsistent,
        "warning",
        "indeterminate",
        "activity-page",
        "/coverage/totalRecords",
        "activity-page",
        "/coverage/totalRecords",
        "Declared totalRecords is missing for a complete coverage claim.",
      );
    } else if (new Set(totals).size > 1) {
      coverageLimitations.push("Declared totalRecords changed across pages.");
      addFinding(
        RECONCILE_RULE_IDS.totalRecordsInconsistent,
        "error",
        "indeterminate",
        "activity-page",
        "/coverage/totalRecords",
        "activity-page",
        "/coverage/totalRecords",
        "Declared totalRecords changed across pages.",
      );
    }
  } else {
    if (orderedPages.some(pageIsTruncated)) {
      coverageLimitations.push("At least one activity page is truncated.");
      addFinding(
        RECONCILE_RULE_IDS.coverageClaimUnsupported,
        "warning",
        "indeterminate",
        "activity-page",
        "/coverage/truncated",
        "activity-page",
        "/coverage/truncated",
        "At least one activity page is truncated.",
      );
    }
    if (providerCoverageClaim === "subset") {
      coverageLimitations.push("Provider coverage is declared as a subset.");
      if (orderedPages.some(pageHasNextPage)) {
        coverageLimitations.push(
          "At least one activity page indicates a next page; only provided pages were examined.",
        );
      }
    }
    const totals = orderedPages
      .map(pageTotalRecords)
      .filter((value): value is number => value !== undefined);
    if (new Set(totals).size > 1) {
      coverageLimitations.push("Declared totalRecords changed across pages.");
      addFinding(
        RECONCILE_RULE_IDS.totalRecordsInconsistent,
        "error",
        "indeterminate",
        "activity-page",
        "/coverage/totalRecords",
        "activity-page",
        "/coverage/totalRecords",
        "Declared totalRecords changed across pages.",
      );
    }
  }
  if (orderedPages.some(pageIsTruncated) && providerCoverageClaim === "complete") {
    coverageLimitations.push("At least one activity page is truncated.");
    addFinding(
      RECONCILE_RULE_IDS.coverageClaimUnsupported,
      "warning",
      "indeterminate",
      "activity-page",
      "/coverage/truncated",
      "activity-page",
      "/coverage/truncated",
      "At least one activity page is truncated.",
    );
  }

  let observedMappedCount = 0;
  let observedUnmapped = false;
  const allRecordIds = new Set<string>();

  // First qualify each occurrence for source and time trust. Only qualified
  // candidates enter duplicate/conflict grouping, so an untrusted page cannot
  // overwrite a trusted record's discrepancy.
  const groupedRecords = new Map<string, UniqueRecord[]>();
  let rawRecordCount = 0;
  for (const page of orderedPages) {
    rawRecordCount += page.records.length;
    for (let recordIndex = 0; recordIndex < page.records.length; recordIndex += 1) {
      const item = page.records[recordIndex];
      if (!isRecord(item) || typeof item["recordId"] !== "string") {
        continue;
      }
      allRecordIds.add(item["recordId"]);
      const occurrence = Object.freeze({ page, record: item, recordIndex });
      if (!trustedPages.has(page)) {
        observedUnmapped = true;
        continue;
      }
      if (
        page.exportedAtMs === undefined ||
        (asOfMs !== undefined && page.exportedAtMs > asOfMs)
      ) {
        observedUnmapped = true;
        continue;
      }
      const occurredAtMs = parseStrictUtcTimestamp(item["occurredAt"]);
      if (occurredAtMs === undefined) {
        addFinding(
          RECONCILE_RULE_IDS.timeWindow,
          "error",
          "unsupported",
          "activity-page",
          `/records/${recordIndex}/occurredAt`,
          pageSourceId(page),
          `/records/${recordIndex}/occurredAt`,
          "Activity record timestamp is invalid.",
        );
        observedUnmapped = true;
        continue;
      }
      if (asOfMs !== undefined && occurredAtMs > asOfMs) {
        hasIndeterminate = true;
        observedUnmapped = true;
        addFinding(
          RECONCILE_RULE_IDS.timeWindow,
          "warning",
          "indeterminate",
          "activity-page",
          `/records/${recordIndex}/occurredAt`,
          pageSourceId(page),
          `/records/${recordIndex}/occurredAt`,
          "Activity record timestamp is later than the analysis time.",
        );
        continue;
      }
      if (
        page.exportedAtMs !== undefined &&
        occurredAtMs > page.exportedAtMs
      ) {
        hasIndeterminate = true;
        observedUnmapped = true;
        addFinding(
          RECONCILE_RULE_IDS.timeWindow,
          "error",
          "indeterminate",
          pageSourceId(page),
          "/source/exportedAt",
          pageSourceId(page),
          `/records/${recordIndex}/occurredAt`,
          "Activity record occurred after its page export time.",
        );
        continue;
      }
      const status = item["status"];
      if (status !== "observed" && status !== "failed") {
        hasIndeterminate = true;
        observedUnmapped = true;
        addFinding(
          RECONCILE_RULE_IDS.recordStatus,
          "warning",
          "indeterminate",
          "activity-page",
          `/records/${recordIndex}/status`,
          pageSourceId(page),
          `/records/${recordIndex}/status`,
          "Activity record status is unknown or missing.",
        );
        continue;
      }
      const existing = groupedRecords.get(item["recordId"]);
      if (existing === undefined) {
        groupedRecords.set(item["recordId"], [occurrence]);
      } else {
        existing.push(occurrence);
      }
    }
  }
  if (rawRecordCount > MAX_RECORDS) {
    addFinding(
      RECONCILE_RULE_IDS.inputUnsupported,
      "error",
      "unsupported",
      "activity",
      "/records",
      "activity",
      "/records",
      "Activity record count exceeds the bounded limit.",
    );
  }
  const recordGroups: RecordGroup[] = [];
  for (const [recordId, occurrences] of groupedRecords) {
    const first = occurrences[0];
    if (first === undefined) continue;
    const occurredAtMs = parseStrictUtcTimestamp(
      first.record["occurredAt"],
    );
    if (occurredAtMs === undefined) continue;
    if (occurrences.length > 1) {
      const distinctForms = new Set(
        occurrences.map((item) => canonicalJson(item.record)),
      );
      const conflict = distinctForms.size > 1;
      if (conflict) {
        coverageLimitations.push(
          "Conflicting duplicate event identifiers were excluded from deterministic spend and difference checks.",
        );
        addFinding(
          RECONCILE_RULE_IDS.duplicateEvent,
          "error",
          "indeterminate",
          "activity-page",
          "/records",
          pageSourceId(occurrences[occurrences.length - 1]!.page),
          `/records/${occurrences[occurrences.length - 1]!.recordIndex}/recordId`,
          "Conflicting activity records (including status) share the same event identifier and were excluded.",
        );
        hasIndeterminate = true;
        continue;
      }
      coverageLimitations.push(
        "Duplicate event identifiers were detected; each event was counted at most once.",
      );
      addFinding(
        RECONCILE_RULE_IDS.duplicateEvent,
        "error",
        "indeterminate",
        "activity-page",
        "/records",
        pageSourceId(first.page),
        `/records/${first.recordIndex}/recordId`,
        "Duplicate activity event identifier was detected.",
      );
      if (first.record["status"] === "failed") {
        reportLimitations.push(
          "Failed activity records were excluded from spend checks.",
        );
        continue;
      }
    }
    if (first.record["status"] === "failed") {
      reportLimitations.push(
        "Failed activity records were excluded from spend checks.",
      );
      continue;
    }
    if (recordGroups.length < MAX_RECORDS) {
      recordGroups.push(
        Object.freeze({
          recordId,
          representative: first,
          conflict: false,
          occurredAtMs,
        }),
      );
    }
  }
  const recordsExamined = Math.min(allRecordIds.size, MAX_RECORDS);

  // A complete claim must agree with the deduplicated record count.
  if (providerCoverageClaim === "complete") {
    const totals = orderedPages.map(pageTotalRecords);
    const distinctTotals = new Set(totals);
    if (
      distinctTotals.size === 1 &&
      totals[0] !== undefined &&
      totals[0] !== recordsExamined
    ) {
      coverageLimitations.push(
        "Declared totalRecords does not match the examined unique record count.",
      );
      addFinding(
        RECONCILE_RULE_IDS.totalRecordsInconsistent,
        "error",
        "indeterminate",
        "activity-page",
        "/coverage/totalRecords",
        "activity-page",
        "/coverage/totalRecords",
        "Declared totalRecords does not match the examined unique record count.",
      );
    }
  } else {
    const totals = orderedPages
      .map(pageTotalRecords)
      .filter((value): value is number => value !== undefined);
    if (totals.length > 0 && Math.max(...totals) < recordsExamined) {
      coverageLimitations.push(
        "Declared totalRecords is smaller than the provided record count.",
      );
      addFinding(
        RECONCILE_RULE_IDS.totalRecordsInconsistent,
        "warning",
        "indeterminate",
        "activity-page",
        "/coverage/totalRecords",
        "activity-page",
        "/coverage/totalRecords",
        "Declared totalRecords is smaller than the provided record count.",
      );
    }
  }

  if (pagesProvided === 0) {
    coverageLimitations.push("No activity pages were provided.");
  } else {
    coverageLimitations.push(
      "Only the provided activity pages were examined; this is a subset, not an account-wide ledger.",
    );
  }
  if (providerCoverageClaim === "complete") {
    coverageLimitations.push(
      "The provider declared complete pages, but KASP does not verify account-wide completeness or chain finality.",
    );
  }

  // Report-level trust limitations are fixed and never echo input values.
  reportLimitations.push(
    "A subset of activity records cannot prove complete account spend or full compliance.",
    "Provider coverage claims are self-declared and not independently verified.",
    "KASP does not verify transaction authenticity, delivery, or on-chain finality.",
    "No transaction hashes, RPCs, URLs, or external sources were accessed.",
    "Policy and baseline are separate inputs; a policy cannot substitute for an approval baseline.",
  );
  if (baselineType === "official_post_approval") {
    reportLimitations.push(
      "Baseline is a user-provided official post-approval record; authenticity was not verified.",
    );
  } else if (baselineType === "user_claim") {
    reportLimitations.push(
      "Baseline is a user-transcribed claim only; this is not an official authorization check.",
    );
  } else {
    reportLimitations.push(
      "No usable baseline was selected; no official or claim compliance conclusion is possible.",
    );
  }

  if (
    baseline.status === "resolved" &&
    baseline.selected !== null &&
    !hasUnsupported &&
    asOfMs !== undefined
  ) {
    const selected = baseline.selected;
    const terms = selected.terms;
    let parsedScope: ParsedScope | undefined;
    if (record["scope"] === undefined) {
      hasIndeterminate = true;
      addFinding(
        RECONCILE_RULE_IDS.scopeAssociation,
        "warning",
        "indeterminate",
        "scope-evidence",
        "/scope",
        "activity",
        "/activityPages",
        "No explicit service/session/asset scope evidence was provided.",
      );
    } else {
      const scopeResult = parseScope(
        record["scope"] as ReconcileScopeEvidence,
        selected.targetVersion,
        terms.currency,
        asOfMs,
      );
      if (!scopeResult.ok) {
        if (
          scopeResult.reason === "shape" ||
          scopeResult.reason === "time_invalid"
        ) {
          addFinding(
            RECONCILE_RULE_IDS.inputUnsupported,
            "error",
            "unsupported",
            "scope-evidence",
            "/scope",
            "activity",
            "/activityPages",
            "Scope evidence is malformed or has an invalid time window.",
          );
        } else if (scopeResult.reason === "time_future") {
          hasIndeterminate = true;
          addFinding(
            RECONCILE_RULE_IDS.timeWindow,
            "warning",
            "indeterminate",
            "scope-evidence",
            "/scope/timeWindow",
            "activity",
            "/activityPages",
            "Scope time window is later than the analysis time.",
          );
        } else if (scopeResult.reason === "target") {
          hasIndeterminate = true;
          addFinding(
            RECONCILE_RULE_IDS.scopeAssociation,
            "warning",
            "indeterminate",
            "scope-evidence",
            "/scope/targetVersion",
            "activity",
            "/activityPages",
            "Scope target or service/session association is missing or mismatched.",
          );
        } else {
          hasIndeterminate = true;
          addFinding(
            RECONCILE_RULE_IDS.assetMismatch,
            "warning",
            "indeterminate",
            "scope-evidence",
            "/scope/assetBindings",
            "activity",
            "/activityPages",
            "Asset bindings for the baseline currency are missing or conflicting.",
          );
        }
      } else {
        parsedScope = scopeResult.scope;
      }
    }

    let effectiveWindow: ParsedTimeWindow | undefined;
    if (parsedScope !== undefined) {
      if (baselineType === "official_post_approval") {
        const approvedAtMs = parseStrictUtcTimestamp(selected.approvedAt);
        const expiresAtMs = parseStrictUtcTimestamp(selected.expiresAt);
        if (approvedAtMs === undefined || expiresAtMs === undefined) {
          hasIndeterminate = true;
          addFinding(
            RECONCILE_RULE_IDS.timeWindow,
            "warning",
            "indeterminate",
            "baseline",
            "/expiresAt",
            "activity",
            "/activityPages",
            "The official baseline time window is unavailable.",
          );
        } else {
          effectiveWindow = Object.freeze({
            fromMs: approvedAtMs,
            toMs: expiresAtMs,
            inclusiveEnd: false,
            expectedSourceId: "baseline",
            expectedPath: "/expiresAt",
          });
          if (parsedScope.timeWindow !== undefined) {
            reportLimitations.push(
              "The official approval window was used; the supplied scope time window was not substituted for it.",
            );
          }
        }
      } else if (baselineType === "user_claim") {
        if (parsedScope.timeWindow === undefined) {
          hasIndeterminate = true;
          addFinding(
            RECONCILE_RULE_IDS.timeWindow,
            "warning",
            "indeterminate",
            "scope-evidence",
            "/scope/timeWindow",
            "activity",
            "/activityPages",
            "A user claim has no approval time; an explicit external time window is required.",
          );
        } else {
          effectiveWindow = parsedScope.timeWindow;
          if (
            effectiveWindow.toMs - effectiveWindow.fromMs >
            terms.ttlSeconds * 1000
          ) {
            hasIndeterminate = true;
            addFinding(
              RECONCILE_RULE_IDS.timeWindow,
              "warning",
              "indeterminate",
              "baseline",
              "/terms/ttlSeconds",
              "scope-evidence",
              "/scope/timeWindow",
              "External query window is wider than the baseline TTL; the TTL was not widened.",
            );
            reportLimitations.push(
              "The external scope timeWindow is a query filter, not an approval TTL, and cannot widen the baseline TTL.",
            );
          }
        }
      }
    }

    const binding = parsedScope?.assetBindings.find(
      (candidate) => candidate.currency === terms.currency,
    );
    if (parsedScope !== undefined && binding === undefined) {
      hasIndeterminate = true;
      addFinding(
        RECONCILE_RULE_IDS.assetMismatch,
        "warning",
        "indeterminate",
        "scope-evidence",
        "/scope/assetBindings",
        "activity",
        "/activityPages",
        "No asset binding exists for the baseline currency.",
      );
    }
    if (terms.paymentSource === "undetermined") {
      hasIndeterminate = true;
      addFinding(
        RECONCILE_RULE_IDS.paymentSource,
        "warning",
        "indeterminate",
        "baseline",
        "/terms/paymentSource",
        "activity",
        "/activityPages",
        "The baseline payment source is undetermined.",
      );
    }

    const spendAmounts: string[] = [];
    const observedTimesMs: number[] = [];
    if (parsedScope !== undefined) {
      if (binding === undefined) {
        observedUnmapped = true;
      }
      for (const group of recordGroups) {
        const item = group.representative;
        const serviceId = item.record["serviceId"];
        const sessionId = item.record["sessionId"];
        let associated = true;
        if (
          typeof serviceId !== "string" ||
          !parsedScope.serviceIds.has(serviceId)
        ) {
          associated = false;
          hasIndeterminate = true;
          observedUnmapped = true;
          addFinding(
            RECONCILE_RULE_IDS.serviceAssociation,
            "warning",
            "indeterminate",
            "scope-evidence",
            "/scope/serviceIds",
            pageSourceId(item.page),
            `/records/${item.recordIndex}/serviceId`,
            "Activity record service cannot be associated with the declared scope.",
          );
        }
        if (
          typeof sessionId !== "string" ||
          !parsedScope.sessionIds.has(sessionId)
        ) {
          associated = false;
          hasIndeterminate = true;
          observedUnmapped = true;
          addFinding(
            RECONCILE_RULE_IDS.sessionAssociation,
            "warning",
            "indeterminate",
            "scope-evidence",
            "/scope/sessionIds",
            pageSourceId(item.page),
            `/records/${item.recordIndex}/sessionId`,
            "Activity record session cannot be associated with the declared scope.",
          );
        }
        if (!associated) {
          continue;
        }

        const occurredAtMs = group.occurredAtMs;
        let recordTimeTrusted = true;
        if (effectiveWindow !== undefined) {
          const before = occurredAtMs < effectiveWindow.fromMs;
          const after = effectiveWindow.inclusiveEnd
            ? occurredAtMs > effectiveWindow.toMs
            : occurredAtMs >= effectiveWindow.toMs;
          if (before || after) {
            observedUnmapped = true;
            recordTimeTrusted = false;
            if (baselineType === "official_post_approval") {
              addFinding(
                RECONCILE_RULE_IDS.timeWindow,
                "error",
                "discrepancy",
                effectiveWindow.expectedSourceId,
                effectiveWindow.expectedPath,
                pageSourceId(item.page),
                `/records/${item.recordIndex}/occurredAt`,
                "Activity record time is outside the official approval window.",
              );
            } else {
              hasIndeterminate = true;
              addFinding(
                RECONCILE_RULE_IDS.timeWindow,
                "warning",
                "indeterminate",
                effectiveWindow.expectedSourceId,
                effectiveWindow.expectedPath,
                pageSourceId(item.page),
                `/records/${item.recordIndex}/occurredAt`,
                "Activity record time is outside the external query window; this does not prove a claim discrepancy.",
              );
              reportLimitations.push(
                "A user claim has no approval time; an external query window is only a scope filter, and records outside it are not treated as claim discrepancies.",
              );
            }
          }
        }
        if (!recordTimeTrusted) {
          continue;
        }
        observedTimesMs.push(occurredAtMs);

        const paymentSource = item.record["paymentSource"];
        if (paymentSource === "undetermined") {
          hasIndeterminate = true;
          addFinding(
            RECONCILE_RULE_IDS.paymentSource,
            "warning",
            "indeterminate",
            "baseline",
            "/terms/paymentSource",
            pageSourceId(item.page),
            `/records/${item.recordIndex}/paymentSource`,
            "Activity payment source is undetermined.",
          );
        } else if (
          terms.paymentSource !== "undetermined" &&
          paymentSource !== terms.paymentSource
        ) {
          addFinding(
            RECONCILE_RULE_IDS.paymentSource,
            "error",
            "discrepancy",
            "baseline",
            "/terms/paymentSource",
            pageSourceId(item.page),
            `/records/${item.recordIndex}/paymentSource`,
            "Activity payment source differs from the baseline.",
          );
        }
        if (binding === undefined) {
          continue;
        }

        const amount = item.record["amount"];
        if (!isRecord(amount) || !isRecord(amount["asset"])) {
          addFinding(
            RECONCILE_RULE_IDS.assetMismatch,
            "error",
            "unsupported",
            "activity-page",
            `/records/${item.recordIndex}/amount`,
            pageSourceId(item.page),
            `/records/${item.recordIndex}/amount`,
            "Activity amount structure is unsupported.",
          );
          observedUnmapped = true;
          continue;
        }
        const asset = amount["asset"];
        const atomicAmount = amount["atomicAmount"];
        if (typeof atomicAmount !== "string") {
          addFinding(
            RECONCILE_RULE_IDS.assetMismatch,
            "error",
            "unsupported",
            "activity-page",
            `/records/${item.recordIndex}/amount`,
            pageSourceId(item.page),
            `/records/${item.recordIndex}/amount`,
            "Activity amount is not an atomic integer string.",
          );
          observedUnmapped = true;
          continue;
        }
        try {
          assertAsset({
            chain: String(asset["chain"]),
            assetId: String(asset["assetId"]),
            decimals: Number(asset["decimals"]),
          });
          parseAtomicAmount(atomicAmount, Number(asset["decimals"]));
        } catch (error) {
          if (error instanceof MoneyError) {
            addFinding(
              RECONCILE_RULE_IDS.assetMismatch,
              "error",
              "unsupported",
              "activity-page",
              `/records/${item.recordIndex}/amount`,
              pageSourceId(item.page),
              `/records/${item.recordIndex}/amount`,
              "Activity amount or asset metadata is invalid.",
            );
            observedUnmapped = true;
            continue;
          }
          throw error;
        }
        if (
          !isSameAsset(
            {
              chain: String(asset["chain"]),
              assetId: String(asset["assetId"]),
              decimals: Number(asset["decimals"]),
            },
            {
              chain: binding.chain,
              assetId: binding.assetId,
              decimals: binding.decimals,
            },
          )
        ) {
          hasIndeterminate = true;
          observedUnmapped = true;
          addFinding(
            RECONCILE_RULE_IDS.assetMismatch,
            "warning",
            "indeterminate",
            "scope-evidence",
            "/scope/assetBindings",
            pageSourceId(item.page),
            `/records/${item.recordIndex}/amount/asset`,
            "Activity asset does not match the explicit binding for the baseline currency.",
          );
          continue;
        }
        const amountDecimal = formatAtomicDecimal(
          atomicAmount,
          Number(asset["decimals"]),
        );
        try {
          if (
            compareDecimals(
              amountDecimal,
              terms.perCallLimit,
              terms.currency,
              terms.currency,
            ) > 0
          ) {
            addFinding(
              RECONCILE_RULE_IDS.perCallLimit,
              "error",
              "discrepancy",
              "baseline",
              "/terms/perCallLimit",
              pageSourceId(item.page),
              `/records/${item.recordIndex}/amount`,
              "Activity record amount exceeds the baseline per-call limit.",
            );
          }
        } catch (error) {
          if (error instanceof MoneyError) {
            addFinding(
              RECONCILE_RULE_IDS.inputUnsupported,
              "error",
              "unsupported",
              "baseline",
              "/terms/perCallLimit",
              pageSourceId(item.page),
              `/records/${item.recordIndex}/amount`,
              "Amount comparison could not be completed exactly.",
            );
            observedUnmapped = true;
            continue;
          }
          throw error;
        }
        spendAmounts.push(amountDecimal);
        observedMappedCount += 1;
      }
    }

    const ttlMs = terms.ttlSeconds * 1000;
    if (observedTimesMs.length >= 2) {
      const spanMs =
        Math.max(...observedTimesMs) - Math.min(...observedTimesMs);
      if (spanMs > ttlMs) {
        hasIndeterminate = true;
        addFinding(
          RECONCILE_RULE_IDS.timeWindow,
          "warning",
          "indeterminate",
          "baseline",
          "/terms/ttlSeconds",
          "activity",
          "/records",
          "Observed activity span exceeds the baseline TTL; the query window does not widen it.",
        );
        reportLimitations.push(
          "Observed activity span exceeds the baseline TTL; the external query window does not widen it.",
        );
      }
    }

    if (observedMappedCount === 0) {
      hasIndeterminate = true;
      addFinding(
        RECONCILE_RULE_IDS.recordStatus,
        "warning",
        "indeterminate",
        "activity-page",
        "/records",
        "activity",
        "/activityPages",
        "No valid observed activity record could be reconciled.",
      );
    } else if (spendAmounts.length > 0) {
      try {
        if (exceedsTotalLimit(spendAmounts, terms.totalLimit)) {
          addFinding(
            RECONCILE_RULE_IDS.totalLimit,
            "error",
            "discrepancy",
            "baseline",
            "/terms/totalLimit",
            "activity",
            "/records",
            "Comparable observed activity lower bound exceeds the baseline total limit.",
          );
          if (observedUnmapped) {
            reportLimitations.push(
              "The reported total is a lower bound; unassociated, untrusted, or unconvertible records were excluded.",
            );
          }
        } else if (observedUnmapped) {
          hasIndeterminate = true;
          addFinding(
            RECONCILE_RULE_IDS.totalLimit,
            "warning",
            "indeterminate",
            "baseline",
            "/terms/totalLimit",
            "activity",
            "/records",
            "Total observed activity could not be proven within the baseline total limit because one or more records were not comparable.",
          );
          reportLimitations.push(
            "The reported total is a lower bound; unassociated, untrusted, or unconvertible records were excluded.",
          );
        }
      } catch (error) {
        if (error instanceof MoneyError) {
          addFinding(
            RECONCILE_RULE_IDS.inputUnsupported,
            "error",
            "unsupported",
            "baseline",
            "/terms/totalLimit",
            "activity",
            "/records",
            "Total amount comparison could not be completed exactly.",
          );
        } else {
          throw error;
        }
      }
    } else if (observedUnmapped) {
      hasIndeterminate = true;
      addFinding(
        RECONCILE_RULE_IDS.totalLimit,
        "warning",
        "indeterminate",
        "baseline",
        "/terms/totalLimit",
        "activity",
        "/records",
        "Total observed activity could not be computed because no comparable records were available.",
      );
    }
  } else if (baseline.status === "resolved" && baseline.selected !== null) {
    // Baseline resolved but activity input or asOf is unusable; never pass.
    hasIndeterminate = true;
  }

  if (baselineType === "none" && !hasUnsupported) {
    hasIndeterminate = true;
  }

  // Prioritize errors; cap findings without losing the conclusion.
  const sortedFindings = [...findings].sort((left, right) => {
    const severityRank = (severity: string): number =>
      severity === "error" ? 0 : severity === "warning" ? 1 : 2;
    const rank =
      severityRank(left.report.severity) -
      severityRank(right.report.severity);
    if (rank !== 0) return rank;
    const keys: ReadonlyArray<readonly [string, string]> = [
      [left.report.ruleId, right.report.ruleId],
      [left.report.expectedSource.sourceId, right.report.expectedSource.sourceId],
      [left.report.expectedSource.evidencePath, right.report.expectedSource.evidencePath],
      [left.report.actualSource.sourceId, right.report.actualSource.sourceId],
      [left.report.actualSource.evidencePath, right.report.actualSource.evidencePath],
      [left.report.message, right.report.message],
    ];
    for (const [leftKey, rightKey] of keys) {
      const comparison = compareStrings(leftKey, rightKey);
      if (comparison !== 0) return comparison;
    }
    return 0;
  });
  const keptFindings = sortedFindings.slice(0, MAX_FINDINGS);
  const omittedFindings = Math.max(0, sortedFindings.length - keptFindings.length);
  if (omittedFindings > 0) {
    reportLimitations.push(
      `Findings were truncated: ${omittedFindings} omitted; errors are preserved first.`,
    );
  }

  let conclusion: ReconcileConclusion;
  if (hasUnsupported) {
    conclusion = "unsupported_input";
  } else if (hasDiscrepancy) {
    conclusion = "discrepancy_detected";
  } else if (hasIndeterminate || observedMappedCount === 0) {
    conclusion = "indeterminate";
  } else {
    conclusion = "no_discrepancy_in_covered_fields";
  }

  const origins: BaselineDocumentDataOrigin[] = [];
  if (baseline.selected !== null) {
    origins.push(baseline.dataOrigin);
  }
  for (const page of orderedPages) {
    origins.push(page.dataOrigin);
  }
  let dataOrigin: BaselineDocumentDataOrigin = "unknown";
  if (origins.length > 0 && !origins.includes("unknown")) {
    const first = origins[0];
    if (first !== undefined) {
      dataOrigin = origins.every((origin) => origin === first)
        ? first
        : "derived";
    }
  }

  const coverage: ReconcileCoverageReport = Object.freeze({
    scope: pagesProvided === 0 ? "unknown" : "subset",
    pagesProvided,
    recordsExamined,
    providerCoverageClaim,
    limitations: finalizeLimitations(
      [
        ...(pagesProvided === 0
          ? ["No activity pages were provided."]
          : [
              "Only the provided activity pages were examined; this is a subset, not an account-wide ledger.",
            ]),
        ...(providerCoverageClaim === "complete"
          ? [
              "The provider declared complete pages, but KASP does not verify account-wide completeness or chain finality.",
            ]
          : []),
      ],
      coverageLimitations,
    ),
  });
  const reportFindings = Object.freeze(
    keptFindings.map((item) => item.report),
  );
  const reportLimitationsFinal = finalizeLimitations(
    [
      ...(baselineType === "official_post_approval"
        ? [
            "Baseline is a user-provided official post-approval record; authenticity was not verified.",
          ]
        : baselineType === "user_claim"
          ? [
              "Baseline is a user-transcribed claim only; this is not an official authorization check.",
            ]
          : [
              "No usable baseline was selected; no official or claim compliance conclusion is possible.",
            ]),
      "A subset of activity records cannot prove complete account spend or full compliance.",
      "Provider coverage claims are self-declared and not independently verified.",
      "KASP does not verify transaction authenticity, delivery, or on-chain finality.",
      "No transaction hashes, RPCs, URLs, or external sources were accessed.",
      "Policy and baseline are separate inputs; a policy cannot substitute for an approval baseline.",
      ...(omittedFindings > 0
        ? [
            `Findings were truncated: ${omittedFindings} omitted; errors are preserved first.`,
          ]
        : []),
      ...(baseline.asOf === null
        ? [
            "The explicit asOf timestamp was invalid; generatedAt uses a fixed epoch sentinel.",
          ]
        : []),
    ],
    reportLimitations,
  );
  const report: KaspReconcileReport = Object.freeze({
    schemaVersion: "kasp.reconcile.v1" as const,
    kind: "reconcile_report" as const,
    dataOrigin,
    generatedAt,
    projectVersion: PROJECT_VERSION,
    baselineType,
    conclusion,
    coverage,
    findings: reportFindings,
    limitations: reportLimitationsFinal,
  });
  const exitCode: ReconcileExitCode = RECONCILE_EXIT_CODES[conclusion];
  return Object.freeze({
    ruleSetVersion: RECONCILE_RULE_SET_VERSION,
    exitCode,
    exitCodeName: RECONCILE_EXIT_CODE_NAMES[exitCode],
    conclusion,
    baseline,
    coverage,
    findings: reportFindings,
    limitations: reportLimitationsFinal,
    report,
  });
}

export function reconcileExitCode(conclusion: ReconcileConclusion): ReconcileExitCode {
  return RECONCILE_EXIT_CODES[conclusion];
}

export function serializeReconcileJson(output: ReconcileOutput): string {
  return `${JSON.stringify(output.report, null, 2)}\n`;
}
