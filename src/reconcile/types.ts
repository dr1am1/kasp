import type { SchemaBundle } from "../schema.js";
import type { ConstraintClass } from "../rules/types.js";
import type {
  BaselineDecision,
  BaselineDocumentDataOrigin,
  BaselineType,
} from "../baseline/types.js";

export type ReconcileConclusion =
  | "discrepancy_detected"
  | "no_discrepancy_in_covered_fields"
  | "indeterminate"
  | "unsupported_input";

export const RECONCILE_RULE_SET_VERSION = "kasp.reconcile-rules/1";

export const RECONCILE_EXIT_CODES = Object.freeze({
  no_discrepancy_in_covered_fields: 0,
  discrepancy_detected: 1,
  unsupported_input: 2,
  indeterminate: 3,
} as const);

export type ReconcileExitCode = 0 | 1 | 2 | 3;

export const RECONCILE_EXIT_CODE_NAMES = Object.freeze({
  0: "no_discrepancy_in_covered_fields",
  1: "discrepancy_detected",
  2: "unsupported_input",
  3: "indeterminate",
} as const);

export const RECONCILE_RULE_IDS = Object.freeze({
  baselineUnavailable: "KASP-RECONCILE-001",
  inputUnsupported: "KASP-RECONCILE-002",
  duplicatePage: "KASP-RECONCILE-003",
  missingPage: "KASP-RECONCILE-004",
  pageOrder: "KASP-RECONCILE-005",
  recordCountMismatch: "KASP-RECONCILE-006",
  totalRecordsInconsistent: "KASP-RECONCILE-007",
  coverageClaimUnsupported: "KASP-RECONCILE-008",
  duplicateEvent: "KASP-RECONCILE-009",
  sourceIssue: "KASP-RECONCILE-010",
  scopeAssociation: "KASP-RECONCILE-011",
  serviceAssociation: "KASP-RECONCILE-012",
  sessionAssociation: "KASP-RECONCILE-013",
  assetMismatch: "KASP-RECONCILE-014",
  paymentSource: "KASP-RECONCILE-015",
  timeWindow: "KASP-RECONCILE-016",
  perCallLimit: "KASP-RECONCILE-017",
  totalLimit: "KASP-RECONCILE-018",
  recordStatus: "KASP-RECONCILE-019",
  policySeparation: "KASP-RECONCILE-020",
} as const);

export type ReconcileRuleId =
  (typeof RECONCILE_RULE_IDS)[keyof typeof RECONCILE_RULE_IDS];

export interface ReconcileAssetBinding {
  readonly currency: string;
  readonly chain: string;
  readonly assetId: string;
  readonly decimals: number;
}

export interface ReconcileTimeWindow {
  readonly from: string;
  readonly to: string;
}

export interface ReconcileScopeEvidence {
  readonly targetVersion: string;
  readonly serviceIds: readonly string[];
  readonly sessionIds: readonly string[];
  readonly assetBindings: readonly ReconcileAssetBinding[];
  readonly timeWindow?: ReconcileTimeWindow;
}

export interface ReconcileInput {
  readonly asOf: string;
  readonly expectedTargetVersion: string;
  readonly official?: unknown;
  readonly claim?: unknown;
  readonly draft?: unknown;
  /** Validated as a policy only; never substituted for an approval baseline. */
  readonly policy?: unknown;
  readonly activityPages: readonly unknown[];
  readonly scope?: ReconcileScopeEvidence;
  readonly schema: Pick<SchemaBundle, "validate">;
}

export interface ReconcileSourceRef {
  readonly sourceId: string;
  readonly evidencePath: string;
  readonly observedAt?: string;
}

export interface ReconcileFindingReport {
  readonly ruleId: string;
  readonly severity: "info" | "warning" | "error";
  readonly constraintClass: ConstraintClass;
  readonly expectedSource: ReconcileSourceRef;
  readonly actualSource: ReconcileSourceRef;
  readonly message: string;
}

export interface ReconcileCoverageReport {
  readonly scope: "subset" | "unknown";
  readonly pagesProvided: number;
  readonly recordsExamined: number;
  readonly providerCoverageClaim: "none" | "subset" | "complete";
  readonly limitations: readonly string[];
}

export interface KaspReconcileReport {
  readonly schemaVersion: "kasp.reconcile.v1";
  readonly kind: "reconcile_report";
  readonly dataOrigin: BaselineDocumentDataOrigin;
  readonly generatedAt: string;
  readonly projectVersion: string;
  readonly baselineType: BaselineType;
  readonly conclusion: ReconcileConclusion;
  readonly coverage: ReconcileCoverageReport;
  readonly findings: readonly ReconcileFindingReport[];
  readonly limitations: readonly string[];
}

export interface ReconcileOutput {
  readonly ruleSetVersion: typeof RECONCILE_RULE_SET_VERSION;
  readonly exitCode: ReconcileExitCode;
  readonly exitCodeName: (typeof RECONCILE_EXIT_CODE_NAMES)[ReconcileExitCode];
  readonly conclusion: ReconcileConclusion;
  readonly baseline: BaselineDecision;
  readonly coverage: ReconcileCoverageReport;
  readonly findings: readonly ReconcileFindingReport[];
  readonly limitations: readonly string[];
  readonly report: KaspReconcileReport;
}
