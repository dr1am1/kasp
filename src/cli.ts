#!/usr/bin/env node
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { loadSchemaBundle } from "./schema.js";
import { validateFixtures } from "./fixtures.js";
import { findPackageRoot } from "./paths.js";
import { MAX_IMPORT_BYTES } from "./io/types.js";
import { CLI_USAGE, parseCliArgs } from "./cli/args.js";
import {
  cliIssue,
  serializeCliError,
  type CliIssue,
} from "./cli/errors.js";
import {
  runReconcileCli,
  runReviewCli,
  type CliExecutionResult,
} from "./cli/run.js";

type ReadResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly issues: readonly CliIssue[] };

function isSupportedLocalPath(value: string): boolean {
  if (value.length === 0 || value.length > 4096) {
    return false;
  }
  if (/[\u0000-\u001f]/u.test(value)) {
    return false;
  }
  if (/^(?:https?|ftp|file|data|ssh|ws|wss):/iu.test(value)) {
    return false;
  }
  if (value.startsWith("\\\\") || value.startsWith("//")) {
    return false;
  }
  return true;
}

async function readBoundedInput(rawPath: string): Promise<ReadResult> {
  if (!isSupportedLocalPath(rawPath)) {
    return {
      ok: false,
      issues: Object.freeze([cliIssue("CLI_PATH_UNSUPPORTED", "/input")]),
    };
  }
  let handle;
  try {
    handle = await open(resolve(process.cwd(), rawPath), "r");
  } catch {
    return {
      ok: false,
      issues: Object.freeze([cliIssue("CLI_INPUT_READ_FAILED", "/input")]),
    };
  }
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) {
      return {
        ok: false,
        issues: Object.freeze([cliIssue("CLI_INPUT_READ_FAILED", "/input")]),
      };
    }
    if (metadata.size > MAX_IMPORT_BYTES) {
      return {
        ok: false,
        issues: Object.freeze([
          cliIssue("INPUT_TOO_LARGE", "/input", {
            limit: MAX_IMPORT_BYTES,
            length: metadata.size,
          }),
        ]),
      };
    }
    const buffer = Buffer.alloc(MAX_IMPORT_BYTES + 1);
    let total = 0;
    while (total < buffer.length) {
      const result = await handle.read(
        buffer,
        total,
        buffer.length - total,
        total,
      );
      if (result.bytesRead === 0) break;
      total += result.bytesRead;
    }
    if (total > MAX_IMPORT_BYTES) {
      return {
        ok: false,
        issues: Object.freeze([
          cliIssue("INPUT_TOO_LARGE", "/input", {
            limit: MAX_IMPORT_BYTES,
            length: total,
          }),
        ]),
      };
    }
    return { ok: true, bytes: buffer.subarray(0, total) };
  } catch {
    return {
      ok: false,
      issues: Object.freeze([cliIssue("CLI_INPUT_READ_FAILED", "/input")]),
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function validateFixturesCommand(packageRoot: string): Promise<number> {
  const schema = await loadSchemaBundle(packageRoot);
  const results = await validateFixtures(packageRoot, schema);
  const failures = results.filter((result) => !result.passed);

  for (const result of results) {
    process.stdout.write(
      `${result.passed ? "PASS" : "FAIL"} ${result.file} ` +
        `(expected ${result.expected}, got ${result.actual})\n`,
    );
    for (const issue of result.issues.slice(0, 8)) {
      process.stdout.write(`  ${issue.path} [${issue.keyword}] ${issue.message}\n`);
    }
    if (result.issues.length > 8) {
      process.stdout.write(`  ... ${result.issues.length - 8} more issues\n`);
    }
  }
  process.stdout.write(
    `${results.length - failures.length}/${results.length} fixtures passed\n`,
  );
  return failures.length === 0 ? 0 : 1;
}

async function main(argv: readonly string[]): Promise<number> {
  const invocation = parseCliArgs(argv);
  if (invocation.command === "help") {
    process.stdout.write(`${CLI_USAGE}\n`);
    return 0;
  }
  if (invocation.command === "unsupported") {
    process.stderr.write(serializeCliError(invocation.issues));
    process.stderr.write(`${CLI_USAGE}\n`);
    return 2;
  }

  const packageRoot = findPackageRoot();
  if (invocation.command === "validate-fixtures") {
    return validateFixturesCommand(packageRoot);
  }

  const schema = await loadSchemaBundle(packageRoot);
  const input = await readBoundedInput(invocation.input);
  if (!input.ok) {
    process.stderr.write(serializeCliError(input.issues));
    return 2;
  }
  const result: CliExecutionResult =
    invocation.command === "review"
      ? runReviewCli(input.bytes, { format: invocation.format }, schema)
      : runReconcileCli(input.bytes, { format: invocation.format }, schema);
  if (result.stdout.length > 0) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr.length > 0) {
    process.stderr.write(result.stderr);
  }
  return result.exitCode;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    process.stderr.write(
      serializeCliError([cliIssue("CLI_INTERNAL_ERROR", "/cli")]),
    );
    process.exitCode = 2;
  },
);
