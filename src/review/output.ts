import {
  RULE_IDS,
  type CapabilityAssessment,
  type BudgetComparison,
  type CapabilityConstraintId,
  type ConstraintClass,
  type OverallStatus,
  type PaymentSource,
  type PaymentSourceAnalysis,
  type PaymentSourceEvidenceStatus,
  type PolicyTrustStatus,
  type ReviewCoverage,
  type ReviewDraft,
  type ReviewFinding,
  type ReviewOutcome,
  type TtlComparison,
} from "../rules/types.js";
import { PROJECT_VERSION } from "../version.js";
import { renderReviewMarkdown } from "./markdown.js";
import {
  MAX_DISPLAY_TEXT,
  MAX_LIMITATION_TEXT,
  sanitizeEvidencePath,
  sanitizePlainText,
} from "./sanitize.js";

export const REVIEW_RULE_SET_VERSION = "kasp.review-rules/1";

export type ReviewDataOrigin =
  | "synthetic"
  | "public_source"
  | "user_provided_redacted"
  | "derived"
  | "unknown";

const DATA_ORIGINS: readonly ReviewDataOrigin[] = Object.freeze([
  "synthetic",
  "public_source",
  "user_provided_redacted",
  "derived",
  "unknown",
]);

export interface ReviewOutputOptions {
  readonly asOf: string;
  readonly dataOrigin?: ReviewDataOrigin;
}

export interface ReviewSourceRef {
  readonly sourceId: string;
  readonly evidencePath: string;
}

export interface ReviewFindingReport {
  readonly ruleId: string;
  readonly severity: "info" | "warning" | "error";
  readonly constraintClass: ConstraintClass;
  readonly expectedSource: ReviewSourceRef;
  readonly actualSource: ReviewSourceRef;
  readonly message: string;
}

export interface ReviewConstraintReport {
  readonly constraintId: CapabilityConstraintId;
  readonly constraintClass: ConstraintClass;
  readonly targetVersion: string;
  readonly evidenceSource: ReviewSourceRef;
}

export interface ReviewPolicyAssessmentReport {
  readonly contentParsed: true;
  readonly trustStatus: PolicyTrustStatus;
  readonly note: string;
}

export interface KaspReviewReport {
  readonly schemaVersion: "kasp.review.v1";
  readonly kind: "review_report";
  readonly dataOrigin: ReviewDataOrigin;
  readonly generatedAt: string;
  readonly projectVersion: string;
  readonly targetVersion: string;
  readonly policyAssessment: ReviewPolicyAssessmentReport;
  readonly outcome: ReviewOutcome;
  readonly budgetComparison: Exclude<BudgetComparison, "indeterminate">;
  readonly constraints: readonly ReviewConstraintReport[];
  readonly findings: readonly ReviewFindingReport[];
  readonly limitations: readonly string[];
}

export interface ReviewCapabilityProjection {
  readonly constraintId: CapabilityConstraintId;
  readonly constraintClass: ConstraintClass;
  readonly targetVersion: string;
  readonly ruleId: string;
  readonly reason: string;
  readonly sourceId: string;
  readonly evidencePath: string;
  readonly kaspCanBlock: false;
  readonly assessmentBasis:
    | "conservative_default"
    | "explicit_input_not_runtime_verified";
}

export interface ReviewPaymentSourceProjection {
  readonly preferred: PaymentSource;
  readonly allowed: readonly PaymentSource[];
  readonly disallowed: readonly PaymentSource[];
  readonly draftSource: PaymentSource;
  readonly evidenceStatus: PaymentSourceEvidenceStatus;
  readonly reportedSource: PaymentSource;
  readonly runtimeSource: "not_determined";
  readonly externalConditions: readonly {
    readonly code: string;
    readonly message: string;
  }[];
}

export interface ReviewOutput {
  readonly ruleSetVersion: string;
  readonly asOf: string;
  readonly dataOrigin: ReviewDataOrigin;
  readonly baselineStatus: "unapproved_draft_not_approval_baseline";
  readonly importedDraft: true;
  readonly reviewIsApproval: false;
  readonly authorizesPayment: false;
  readonly generatesShellCommands: false;
  readonly policyId: string;
  readonly policyTrustStatus: PolicyTrustStatus;
  readonly targetVersion: string;
  readonly outcome: ReviewOutcome;
  readonly budgetComparison: BudgetComparison;
  readonly overallStatus: OverallStatus;
  readonly ttlComparison: TtlComparison;
  readonly coverage: ReviewCoverage;
  readonly findingsOmitted: number;
  readonly capabilities: readonly ReviewCapabilityProjection[];
  readonly paymentSource: ReviewPaymentSourceProjection;
  readonly report: KaspReviewReport;
  readonly markdown: string;
}

export type ReviewOutputBase = Omit<ReviewOutput, "markdown">;

export class ReviewOutputError extends Error {
  readonly code: "AS_OF_INVALID" | "DATA_ORIGIN_INVALID";

  constructor(code: ReviewOutputError["code"], message: string) {
    super(message);
    this.name = "ReviewOutputError";
    this.code = code;
  }
}

const BASELINE_NOTE =
  "Rule set kasp.review-rules/1; baseline unapproved_draft_not_approval_baseline; parsed locally; not an approval or payment authorization.";
const EXTERNAL_CAPABILITY_REASON =
  "External capability declaration; not runtime verified by KASP.";
const EXTERNAL_CAPABILITY_FINDING_MESSAGE =
  "External capability declaration; not runtime verified by KASP.";
const EXTERNAL_CAPABILITY_SOURCE_ID = "external-capability-evidence";
const CAPABILITY_FINDING_RULE_IDS: ReadonlySet<string> = new Set([
  RULE_IDS.capabilityEnforced,
  RULE_IDS.capabilityRecordedOnly,
  RULE_IDS.capabilityLocalOnly,
  RULE_IDS.capabilityUnknownForVersion,
]);

function compareStrings(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isValidUtcTimestamp(value: string): boolean {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/.exec(
      value,
    );
  if (match === null || value.length > 40) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  return (
    Number.isSafeInteger(year) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59
  );
}

function sanitizeIdentifier(value: unknown, fallback: string): string {
  const text = sanitizePlainText(value, 128)
    .replace(/[^A-Za-z0-9._:-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  if (text.length === 0 || !/^[A-Za-z0-9]/u.test(text)) {
    return fallback;
  }
  return text.slice(0, 128);
}

function sanitizeTargetVersion(value: unknown): string {
  const text = sanitizePlainText(value, 64)
    .replace(/[^A-Za-z0-9._:/-]+/gu, "-")
    .replace(/^[^A-Za-z0-9]+/u, "");
  return /^[A-Za-z0-9]/u.test(text) && text.length > 0 ? text.slice(0, 64) : "unknown";
}

function sanitizeRuleId(value: unknown): string {
  const text = sanitizePlainText(value, 64);
  return /^KASP-[A-Z]+(?:-[A-Z]+)*-[0-9]{3}$/u.test(text)
    ? text
    : "KASP-UNKNOWN-000";
}

function safeCapabilitySourceId(entry: CapabilityAssessment): string {
  return entry.assessmentBasis === "explicit_input_not_runtime_verified"
    ? EXTERNAL_CAPABILITY_SOURCE_ID
    : sanitizeIdentifier(entry.sourceRef.sourceId, "capability");
}

function safeCapabilityReason(entry: CapabilityAssessment): string {
  return entry.assessmentBasis === "explicit_input_not_runtime_verified"
    ? EXTERNAL_CAPABILITY_REASON
    : sanitizePlainText(entry.reason, MAX_DISPLAY_TEXT);
}

function isCapabilityFindingRule(ruleId: string): boolean {
  return CAPABILITY_FINDING_RULE_IDS.has(ruleId);
}

function reportBudgetComparison(
  value: BudgetComparison,
  trustStatus: PolicyTrustStatus,
): KaspReviewReport["budgetComparison"] {
  if (value === "indeterminate") return "not_evaluated";
  if (value === "within_declared_limits" && trustStatus !== "trusted_copy_present") {
    return "not_evaluated";
  }
  return value;
}

function uniqueSortedLimitations(values: readonly string[]): readonly string[] {
  const unique = [...new Set(values.map((value) => sanitizePlainText(value, MAX_LIMITATION_TEXT)))];
  const sorted = unique
    .filter((value) => value.length > 0)
    .sort(compareStrings);
  return Object.freeze(sorted.slice(0, 32));
}

function coverageSummary(values: readonly string[]): string {
  const normalized = uniqueSortedTexts(values, 64);
  return normalized.length === 0 ? "none" : normalized.join(", ");
}

function uniqueSortedTexts(
  values: readonly string[],
  maxLength: number,
  limit = Number.MAX_SAFE_INTEGER,
): readonly string[] {
  const normalized = [
    ...new Set(
      values
        .map((value) => sanitizePlainText(value, maxLength))
        .filter((value) => value.length > 0),
    ),
  ].sort(compareStrings);
  return Object.freeze(normalized.slice(0, limit));
}

interface SanitizedFindings {
  readonly findings: readonly ReviewFindingReport[];
  readonly omitted: number;
}

function sanitizeFindings(review: ReviewDraft): SanitizedFindings {
  const mapped = review.findings
    .map((finding: ReviewFinding) => {
      const capabilityFinding = isCapabilityFindingRule(finding.ruleId);
      return Object.freeze({
        ruleId: sanitizeRuleId(finding.ruleId),
        severity: finding.severity,
        constraintClass: finding.constraintClass,
        expectedSource: Object.freeze({
          sourceId: capabilityFinding
            ? EXTERNAL_CAPABILITY_SOURCE_ID
            : sanitizeIdentifier(
                finding.expectedSource.sourceId,
                "unknown-source",
              ),
          evidencePath: sanitizeEvidencePath(
            finding.expectedSource.evidencePath,
            "/unknown",
          ),
        }),
        actualSource: Object.freeze({
          sourceId: capabilityFinding
            ? EXTERNAL_CAPABILITY_SOURCE_ID
            : sanitizeIdentifier(
                finding.actualSource.sourceId,
                "unknown-source",
              ),
          evidencePath: sanitizeEvidencePath(
            finding.actualSource.evidencePath,
            "/unknown",
          ),
        }),
        message: capabilityFinding
          ? EXTERNAL_CAPABILITY_FINDING_MESSAGE
          : sanitizePlainText(finding.message, MAX_DISPLAY_TEXT),
      });
    })
    .sort((left, right) => {
      const leftRank = left.severity === "error" ? 0 : 1;
      const rightRank = right.severity === "error" ? 0 : 1;
      if (leftRank !== rightRank) return leftRank - rightRank;
      const keys: ReadonlyArray<readonly [string, string]> = [
        [left.ruleId, right.ruleId],
        [left.severity, right.severity],
        [left.constraintClass, right.constraintClass],
        [left.expectedSource.sourceId, right.expectedSource.sourceId],
        [left.expectedSource.evidencePath, right.expectedSource.evidencePath],
        [left.actualSource.sourceId, right.actualSource.sourceId],
        [left.actualSource.evidencePath, right.actualSource.evidencePath],
        [left.message, right.message],
      ];
      for (const [leftKey, rightKey] of keys) {
        const comparison = compareStrings(leftKey, rightKey);
        if (comparison !== 0) return comparison;
      }
      return 0;
    });
  const limit = 64;
  return {
    findings: Object.freeze(mapped.slice(0, limit)),
    omitted: Math.max(0, mapped.length - limit),
  };
}

function sanitizeConstraints(
  review: ReviewDraft,
): readonly ReviewConstraintReport[] {
  return Object.freeze(
    review.capabilityMatrix.entries
      .map((entry) => {
        const sourceId = safeCapabilitySourceId(entry);
        const evidencePath = entry.sourceRef.locator.startsWith("/")
          ? sanitizeEvidencePath(
              entry.sourceRef.locator,
              `/capabilityMatrix/${entry.constraintId}`,
            )
          : `/capabilityMatrix/${entry.constraintId}`;
        return Object.freeze({
          constraintId: entry.constraintId,
          constraintClass: entry.constraintClass,
          targetVersion: sanitizeTargetVersion(entry.targetVersion),
          evidenceSource: Object.freeze({
            sourceId,
            evidencePath,
          }),
        });
      })
      .sort((left, right) => {
        const keys: ReadonlyArray<readonly [string, string]> = [
          [left.constraintId, right.constraintId],
          [left.constraintClass, right.constraintClass],
          [left.targetVersion, right.targetVersion],
          [left.evidenceSource.sourceId, right.evidenceSource.sourceId],
          [left.evidenceSource.evidencePath, right.evidenceSource.evidencePath],
        ];
        for (const [leftKey, rightKey] of keys) {
          const comparison = compareStrings(leftKey, rightKey);
          if (comparison !== 0) return comparison;
        }
        return 0;
      })
      .slice(0, 64),
  );
}

function sanitizeCapabilities(
  review: ReviewDraft,
): readonly ReviewCapabilityProjection[] {
  return Object.freeze(
    review.capabilityMatrix.entries
      .map((entry) => {
        const sourceId = safeCapabilitySourceId(entry);
        const evidencePath = entry.sourceRef.locator.startsWith("/")
          ? sanitizeEvidencePath(
              entry.sourceRef.locator,
              `/capabilityMatrix/${entry.constraintId}`,
            )
          : `/capabilityMatrix/${entry.constraintId}`;
        return Object.freeze({
          constraintId: entry.constraintId,
          constraintClass: entry.constraintClass,
          targetVersion: sanitizeTargetVersion(entry.targetVersion),
          ruleId: sanitizeRuleId(entry.ruleId),
          reason: safeCapabilityReason(entry),
          sourceId,
          evidencePath,
          kaspCanBlock: false as const,
          assessmentBasis: entry.assessmentBasis,
        });
      })
      .sort((left, right) => {
        const keys: ReadonlyArray<readonly [string, string]> = [
          [left.constraintId, right.constraintId],
          [left.constraintClass, right.constraintClass],
          [left.targetVersion, right.targetVersion],
          [left.ruleId, right.ruleId],
          [left.reason, right.reason],
          [left.sourceId, right.sourceId],
          [left.evidencePath, right.evidencePath],
          [left.assessmentBasis, right.assessmentBasis],
        ];
        for (const [leftKey, rightKey] of keys) {
          const comparison = compareStrings(leftKey, rightKey);
          if (comparison !== 0) return comparison;
        }
        return 0;
      })
      .slice(0, 64),
  );
}

function sanitizePaymentSource(
  analysis: PaymentSourceAnalysis,
): ReviewPaymentSourceProjection {
  const allowed = uniqueSortedTexts(analysis.policy.allowed, 64);
  const disallowed = uniqueSortedTexts(analysis.policy.disallowed, 64);
  const externalConditions = analysis.externalConditions
    .map((condition) =>
      Object.freeze({
        code: sanitizeIdentifier(condition.code, "unknown-condition"),
        message: sanitizePlainText(condition.message, MAX_LIMITATION_TEXT),
      }),
    )
    .sort((left, right) => {
      const code = compareStrings(left.code, right.code);
      return code !== 0 ? code : compareStrings(left.message, right.message);
    })
    .slice(0, 32);
  return Object.freeze({
    preferred: analysis.policy.preferred,
    allowed: allowed as readonly PaymentSource[],
    disallowed: disallowed as readonly PaymentSource[],
    draftSource: analysis.draftSource,
    evidenceStatus: analysis.evidenceStatus,
    reportedSource: analysis.reportedSource,
    runtimeSource: "not_determined" as const,
    externalConditions: Object.freeze(externalConditions),
  });
}

function buildLimitations(
  review: ReviewDraft,
  capabilities: readonly ReviewCapabilityProjection[],
  budgetComparison: KaspReviewReport["budgetComparison"],
  omittedFindings: number,
): readonly string[] {
  const fixed = [
    "Baseline: unapproved_draft_not_approval_baseline; the imported draft is not an approval.",
    `Rule set: ${REVIEW_RULE_SET_VERSION}; KASP local rules only.`,
    "Review output does not authorize payment, create approval parameters, or invoke shell commands.",
    `Coverage compared: ${coverageSummary(review.coverage.compared)}.`,
    `Coverage not modeled: ${coverageSummary(review.coverage.notModeled)}.`,
    `Overall status: ${review.overallStatus}; budget comparison: ${budgetComparison}; TTL comparison: ${review.ttlComparison}.`,
    ...(omittedFindings > 0
      ? [
          `Findings were truncated: ${omittedFindings} omitted; errors are preserved first.`,
        ]
      : []),
    ...(capabilities.some(
      (entry) =>
        entry.assessmentBasis === "explicit_input_not_runtime_verified",
    )
      ? [
          "External capability declarations are not runtime verified; KASP does not enforce them.",
        ]
      : []),
  ];
  const optional = [
    ...review.limitations,
    ...capabilities.map(
      (entry) =>
        `Capability ${entry.constraintId}: ${entry.constraintClass}; reason: ${entry.reason}`,
    ),
  ];
  if (review.budgetComparison === "indeterminate") {
    optional.push(
      "Budget comparison was indeterminate; the schema projection uses not_evaluated.",
    );
  }
  if (
    review.policyTrustStatus !== "trusted_copy_present" &&
    review.budgetComparison === "within_declared_limits"
  ) {
    optional.push(
      "Policy trusted-copy evidence is not present; the schema projection reports budgetComparison as not_evaluated.",
    );
  }
  const fixedUnique = uniqueSortedLimitations(fixed);
  const room = Math.max(0, 32 - fixedUnique.length);
  const optionalUnique = uniqueSortedLimitations(optional).slice(0, room);
  return Object.freeze(
    [...new Set([...fixedUnique, ...optionalUnique])]
      .sort(compareStrings)
      .slice(0, 32),
  );
}

function validateOptions(options: ReviewOutputOptions): {
  readonly asOf: string;
  readonly dataOrigin: ReviewDataOrigin;
} {
  if (!isValidUtcTimestamp(options.asOf)) {
    throw new ReviewOutputError(
      "AS_OF_INVALID",
      "asOf must be an explicit valid UTC calendar timestamp ending in Z",
    );
  }
  const dataOrigin = options.dataOrigin ?? "derived";
  if (!DATA_ORIGINS.includes(dataOrigin)) {
    throw new ReviewOutputError(
      "DATA_ORIGIN_INVALID",
      "dataOrigin is not a supported KASP data origin",
    );
  }
  return { asOf: options.asOf, dataOrigin };
}

function buildOutput(review: ReviewDraft, options: ReviewOutputOptions): ReviewOutputBase {
  const { asOf, dataOrigin } = validateOptions(options);
  const targetVersion = sanitizeTargetVersion(review.targetVersion);
  const sanitizedFindings = sanitizeFindings(review);
  const constraints = sanitizeConstraints(review);
  const capabilities = sanitizeCapabilities(review);
  const budgetComparison = reportBudgetComparison(
    review.budgetComparison,
    review.policyTrustStatus,
  );
  const limitations = buildLimitations(
    review,
    capabilities,
    budgetComparison,
    sanitizedFindings.omitted,
  );
  const report: KaspReviewReport = Object.freeze({
    schemaVersion: "kasp.review.v1" as const,
    kind: "review_report" as const,
    dataOrigin,
    generatedAt: asOf,
    projectVersion: PROJECT_VERSION,
    targetVersion,
    policyAssessment: Object.freeze({
      contentParsed: true as const,
      trustStatus: review.policyTrustStatus,
      note: BASELINE_NOTE,
    }),
    outcome: review.outcome,
    budgetComparison,
    constraints,
    findings: sanitizedFindings.findings,
    limitations,
  });
  const coverage: ReviewCoverage = Object.freeze({
    compared: uniqueSortedTexts(review.coverage.compared, 64, 64),
    notModeled: uniqueSortedTexts(review.coverage.notModeled, 64, 64),
  });
  return Object.freeze({
    ruleSetVersion: REVIEW_RULE_SET_VERSION,
    asOf,
    dataOrigin,
    baselineStatus: "unapproved_draft_not_approval_baseline" as const,
    importedDraft: true as const,
    reviewIsApproval: false as const,
    authorizesPayment: false as const,
    generatesShellCommands: false as const,
    policyId: sanitizePlainText(review.policyId, 128),
    policyTrustStatus: review.policyTrustStatus,
    targetVersion,
    outcome: review.outcome,
    budgetComparison: review.budgetComparison,
    overallStatus: review.overallStatus,
    ttlComparison: review.ttlComparison,
    coverage,
    findingsOmitted: sanitizedFindings.omitted,
    capabilities,
    paymentSource: sanitizePaymentSource(review.paymentSourceAnalysis),
    report,
  });
}

/** Builds one shared projection object; JSON and Markdown both read it. */
export function projectReviewOutput(
  review: ReviewDraft,
  options: ReviewOutputOptions,
): ReviewOutput {
  const base = buildOutput(review, options);
  const markdown = renderReviewMarkdown(base);
  return Object.freeze({ ...base, markdown });
}

export function serializeReviewJson(output: ReviewOutput): string {
  return `${JSON.stringify(output.report, null, 2)}\n`;
}

export function serializeReviewMarkdown(output: ReviewOutput): string {
  return output.markdown;
}
