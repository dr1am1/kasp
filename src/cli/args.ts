import { cliIssue, type CliIssue } from "./errors.js";

export type CliOutputFormat = "json" | "markdown";

export interface ValidateFixturesInvocation {
  readonly command: "validate-fixtures";
}

export interface ReviewInvocation {
  readonly command: "review";
  readonly input: string;
  readonly format: CliOutputFormat;
}

export interface ReconcileInvocation {
  readonly command: "reconcile";
  readonly input: string;
  readonly format: "json";
}

export interface HelpInvocation {
  readonly command: "help";
}

export interface UnsupportedInvocation {
  readonly command: "unsupported";
  readonly issues: readonly CliIssue[];
}

export type CliInvocation =
  | ValidateFixturesInvocation
  | ReviewInvocation
  | ReconcileInvocation
  | HelpInvocation
  | UnsupportedInvocation;

export const CLI_USAGE = Object.freeze([
  "usage: kasp <command> [options]",
  "  kasp validate-fixtures",
  "  kasp review --input <file> [--format json|markdown]",
  "  kasp reconcile --input <file> [--format json]",
  "  kasp --help",
  "",
  "Inputs must be explicit local files using the kasp.cli-review.v1 or",
  "kasp.cli-reconcile.v1 request version. URLs, remote paths, and multiple",
  "input files are rejected. KASP never reads the clock, credentials, network,",
  "or environment state while running a review or reconciliation.",
].join("\n"));

function usageFailure(): UnsupportedInvocation {
  return Object.freeze({
    command: "unsupported" as const,
    issues: Object.freeze([cliIssue("CLI_USAGE", "/cli")]),
  });
}

function parseOptions(
  args: readonly string[],
):
  | { readonly ok: true; readonly input: string; readonly format: string }
  | { readonly ok: false; readonly issue: CliIssue } {
  let input: string | undefined;
  let format: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (option !== "--input" && option !== "--format") {
      return { ok: false, issue: cliIssue("CLI_USAGE", "/cli") };
    }
    const value = args[index + 1];
    if (value === undefined || value.length === 0 || value.length > 4096) {
      return {
        ok: false,
        issue: cliIssue("CLI_USAGE", option === "--input" ? "/input" : "/format"),
      };
    }
    if (option === "--input") {
      if (input !== undefined) {
        return { ok: false, issue: cliIssue("CLI_USAGE", "/input") };
      }
      input = value;
    } else {
      if (format !== undefined) {
        return { ok: false, issue: cliIssue("CLI_USAGE", "/format") };
      }
      format = value;
    }
    index += 1;
  }
  if (input === undefined) {
    return { ok: false, issue: cliIssue("CLI_USAGE", "/input") };
  }
  return { ok: true, input, format: format ?? "json" };
}

export function parseCliArgs(argv: readonly string[]): CliInvocation {
  const [command, ...rest] = argv;
  if (command === undefined) {
    return usageFailure();
  }
  if (command === "help" || command === "--help" || command === "-h") {
    return rest.length === 0
      ? Object.freeze({ command: "help" as const })
      : usageFailure();
  }
  if (command === "validate-fixtures") {
    return rest.length === 0
      ? Object.freeze({ command: "validate-fixtures" as const })
      : usageFailure();
  }
  if (command === "review") {
    const parsed = parseOptions(rest);
    if (!parsed.ok) {
      return Object.freeze({
        command: "unsupported" as const,
        issues: Object.freeze([parsed.issue]),
      });
    }
    if (parsed.format !== "json" && parsed.format !== "markdown") {
      return Object.freeze({
        command: "unsupported" as const,
        issues: Object.freeze([cliIssue("CLI_FORMAT_UNSUPPORTED", "/format")]),
      });
    }
    return Object.freeze({
      command: "review" as const,
      input: parsed.input,
      format: parsed.format,
    });
  }
  if (command === "reconcile") {
    const parsed = parseOptions(rest);
    if (!parsed.ok) {
      return Object.freeze({
        command: "unsupported" as const,
        issues: Object.freeze([parsed.issue]),
      });
    }
    if (parsed.format !== "json") {
      return Object.freeze({
        command: "unsupported" as const,
        issues: Object.freeze([cliIssue("CLI_FORMAT_UNSUPPORTED", "/format")]),
      });
    }
    return Object.freeze({
      command: "reconcile" as const,
      input: parsed.input,
      format: "json" as const,
    });
  }
  return usageFailure();
}
