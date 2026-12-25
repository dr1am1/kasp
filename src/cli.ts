#!/usr/bin/env node
import { loadSchemaBundle } from "./schema.js";
import { validateFixtures } from "./fixtures.js";
import { findPackageRoot } from "./paths.js";

async function main(argv: readonly string[]): Promise<number> {
  const [command] = argv;
  const packageRoot = findPackageRoot();

  if (command !== "validate-fixtures") {
    process.stderr.write(
      "usage: kasp validate-fixtures\n" +
        "review CLI and reconcile are not implemented; D6/D7/D8 provide only offline projection, baseline, and reconciliation APIs\n",
    );
    return 2;
  }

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

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : "unknown failure";
    process.stderr.write(`kasp: ${message}\n`);
    process.exitCode = 1;
  },
);
