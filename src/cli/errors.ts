import type { ImportErrorCode } from "../io/types.js";

export const CLI_ERROR_CODES = Object.freeze([
  "CLI_USAGE",
  "CLI_PATH_UNSUPPORTED",
  "CLI_INPUT_READ_FAILED",
  "CLI_FORMAT_UNSUPPORTED",
  "CLI_FIELD_INVALID",
  "CLI_SCOPE_INVALID",
  "CLI_DOCUMENT_KIND_UNSUPPORTED",
  "CLI_DOCUMENT_SCHEMA_INVALID",
  "CLI_REVIEW_FAILED",
  "CLI_INTERNAL_ERROR",
  "AS_OF_INVALID",
] as const);

export type CliErrorCode = (typeof CLI_ERROR_CODES)[number];
export type CliIssueCode = ImportErrorCode | CliErrorCode;

export interface CliIssue {
  readonly code: CliIssueCode;
  readonly path: string;
  readonly limit?: number;
  readonly length?: number;
}

export interface CliIssueDetails {
  readonly limit?: number;
  readonly length?: number;
}

const MAX_CLI_ISSUES = 32;

export function cliIssue(
  code: CliIssueCode,
  path: string,
  details: CliIssueDetails = {},
): CliIssue {
  const issue: {
    code: CliIssueCode;
    path: string;
    limit?: number;
    length?: number;
  } = { code, path };
  if (details.limit !== undefined) {
    issue.limit = details.limit;
  }
  if (details.length !== undefined) {
    issue.length = details.length;
  }
  return Object.freeze(issue);
}

export function normalizeCliIssues(
  issues: readonly CliIssue[],
): readonly CliIssue[] {
  const seen = new Set<string>();
  const unique: CliIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.code}|${issue.path}|${issue.limit ?? ""}|${issue.length ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(issue);
    }
    if (unique.length >= MAX_CLI_ISSUES) {
      break;
    }
  }
  unique.sort((left, right) => {
    if (left.path !== right.path) {
      return left.path < right.path ? -1 : 1;
    }
    if (left.code !== right.code) {
      return left.code < right.code ? -1 : 1;
    }
    return 0;
  });
  return Object.freeze(unique);
}

/**
 * Serializes only fixed issue codes, fixed field paths, and numeric bounds.
 * Raw input text, unknown key names, and filesystem paths are never included.
 */
export function serializeCliError(issues: readonly CliIssue[]): string {
  return `${JSON.stringify(
    {
      status: "unsupported_input",
      issues: normalizeCliIssues(issues),
    },
    null,
    2,
  )}\n`;
}
