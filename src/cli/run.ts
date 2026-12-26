import {
  reconcileActivity,
  serializeReconcileJson,
} from "../reconcile/reconcile.js";
import type { ReconcileInput } from "../reconcile/types.js";
import {
  ReviewOutputError,
  projectReviewOutput,
  serializeReviewJson,
  serializeReviewMarkdown,
  type ReviewOutput,
} from "../review/output.js";
import { reviewPolicyAndDraft } from "../rules/review.js";
import type { ReviewDraft } from "../rules/types.js";
import type { SchemaBundle } from "../schema.js";
import { cliIssue, serializeCliError, type CliIssue } from "./errors.js";
import {
  parseReconcileRequest,
  parseReviewRequest,
  type ReconcileCliRequest,
  type ReviewCliRequest,
} from "./request.js";
import type { CliOutputFormat } from "./args.js";

export const REVIEW_EXIT_CODES = Object.freeze({
  no_local_conflict_in_covered_fields: 0,
  local_conflict_detected: 1,
  unsupported_input: 2,
  indeterminate: 3,
} as const);

export type ReviewExitCode = 0 | 1 | 2 | 3;

export const REVIEW_EXIT_CODE_NAMES = Object.freeze({
  0: "no_local_conflict_in_covered_fields",
  1: "local_conflict_detected",
  2: "unsupported_input",
  3: "indeterminate",
} as const);

export interface CliExecutionResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Review exit code priority: a hard local conflict is not hidden behind an
 * indeterminate comparison. Unsupported input is rejected before review runs.
 */
export function reviewExitCode(output: ReviewOutput): ReviewExitCode {
  if (output.report.findings.some((finding) => finding.severity === "error")) {
    return REVIEW_EXIT_CODES.local_conflict_detected;
  }
  if (
    output.outcome === "completed" &&
    output.overallStatus === "no_local_conflict_in_covered_fields"
  ) {
    return REVIEW_EXIT_CODES.no_local_conflict_in_covered_fields;
  }
  return REVIEW_EXIT_CODES.indeterminate;
}

function failure(
  issues: readonly CliIssue[],
  exitCode = 2,
): CliExecutionResult {
  return Object.freeze({
    exitCode,
    stdout: "",
    stderr: serializeCliError(issues),
  });
}

function success(exitCode: number, stdout: string): CliExecutionResult {
  return Object.freeze({ exitCode, stdout, stderr: "" });
}

function runParsedReview(
  request: ReviewCliRequest,
  format: CliOutputFormat,
): CliExecutionResult {
  let review: ReviewDraft;
  try {
    review = reviewPolicyAndDraft(
      request.policy,
      request.draft,
      request.reviewOptions,
    );
  } catch {
    return failure([cliIssue("CLI_REVIEW_FAILED", "/review")]);
  }
  if (request.reviewLimitations.length > 0) {
    review = Object.freeze({
      ...review,
      overallStatus:
        review.overallStatus === "local_conflict_detected"
          ? review.overallStatus
          : "indeterminate",
      limitations: Object.freeze([
        ...review.limitations,
        ...request.reviewLimitations,
      ]),
    });
  }
  let output: ReviewOutput;
  try {
    output = projectReviewOutput(review, {
      asOf: request.asOf,
      dataOrigin: request.dataOrigin,
    });
  } catch (error) {
    return failure([
      cliIssue(
        error instanceof ReviewOutputError && error.code === "AS_OF_INVALID"
          ? "AS_OF_INVALID"
          : "CLI_REVIEW_FAILED",
        "/review",
      ),
    ]);
  }
  const stdout =
    format === "json"
      ? serializeReviewJson(output)
      : serializeReviewMarkdown(output);
  return success(reviewExitCode(output), stdout);
}

function runParsedReconcile(
  request: ReconcileCliRequest,
  schema: SchemaBundle,
): CliExecutionResult {
  const input: ReconcileInput = {
    asOf: request.asOf,
    expectedTargetVersion: request.expectedTargetVersion,
    activityPages: request.activityPages,
    schema,
    ...(request.official === undefined ? {} : { official: request.official }),
    ...(request.claim === undefined ? {} : { claim: request.claim }),
    ...(request.draft === undefined ? {} : { draft: request.draft }),
    ...(request.policy === undefined ? {} : { policy: request.policy }),
    ...(request.scope === undefined ? {} : { scope: request.scope }),
  };
  try {
    const output = reconcileActivity(input);
    return success(output.exitCode, serializeReconcileJson(output));
  } catch {
    return failure([cliIssue("CLI_INTERNAL_ERROR", "/reconcile")]);
  }
}

export function runReviewCli(
  input: string | Uint8Array,
  options: { readonly format: CliOutputFormat },
  schema: SchemaBundle,
): CliExecutionResult {
  if (options.format !== "json" && options.format !== "markdown") {
    return failure([cliIssue("CLI_FORMAT_UNSUPPORTED", "/format")]);
  }
  const parsed = parseReviewRequest(input, schema);
  if (parsed.status !== "ok") return failure(parsed.issues);
  return runParsedReview(parsed.request, options.format);
}

export function runReconcileCli(
  input: string | Uint8Array,
  options: { readonly format: "json" },
  schema: SchemaBundle,
): CliExecutionResult {
  if (options.format !== "json") {
    return failure([cliIssue("CLI_FORMAT_UNSUPPORTED", "/format")]);
  }
  const parsed = parseReconcileRequest(input, schema);
  if (parsed.status !== "ok") return failure(parsed.issues);
  return runParsedReconcile(parsed.request, schema);
}
