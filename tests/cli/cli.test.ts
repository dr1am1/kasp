import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { findPackageRoot } from "../../src/paths.js";
import { MAX_IMPORT_BYTES } from "../../src/io/types.js";
import {
  runReconcileCli,
  runReviewCli,
} from "../../src/cli/run.js";
import {
  loadSchemaBundle,
  type SchemaBundle,
} from "../../src/schema.js";

const packageRoot = findPackageRoot();
const cliPath = join(packageRoot, "dist", "src", "cli.js");
const reviewInputPath = join(
  packageRoot,
  "fixtures",
  "cli",
  "v1",
  "review-input.json",
);
const reconcileInputPath = join(
  packageRoot,
  "fixtures",
  "cli",
  "v1",
  "reconcile-input.json",
);
const reviewGoldenJson = join(
  packageRoot,
  "fixtures",
  "review",
  "v1",
  "synthetic-review.report.json",
);
const reviewGoldenMarkdown = join(
  packageRoot,
  "fixtures",
  "review",
  "v1",
  "synthetic-review.report.md",
);
const reconcileGoldenJson = join(
  packageRoot,
  "fixtures",
  "cli",
  "v1",
  "reconcile-report.json",
);

let schemaPromise: Promise<SchemaBundle> | undefined;

function schema(): Promise<SchemaBundle> {
  schemaPromise ??= loadSchemaBundle(packageRoot);
  return schemaPromise;
}

function runtimeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env["PATH"] ?? "",
    HOME: tmpdir(),
    USERPROFILE: tmpdir(),
    TEMP: tmpdir(),
    TMP: tmpdir(),
  };
  if (process.platform === "win32") {
    env["SystemRoot"] = process.env["SystemRoot"] ?? "C:\\Windows";
    env["SystemDrive"] = process.env["SystemDrive"] ?? "C:";
    env["ComSpec"] =
      process.env["ComSpec"] ?? "C:\\Windows\\System32\\cmd.exe";
    env["PATHEXT"] =
      process.env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD";
    env["WINDIR"] = process.env["WINDIR"] ?? "C:\\Windows";
  }
  return env;
}

function runCli(
  args: readonly string[],
  cwd: string = packageRoot,
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf8",
    env: runtimeEnv(),
    maxBuffer: 4 * 1024 * 1024,
  });
  return {
    status: result.status ?? -1,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
  };
}

async function withTempDir<T>(
  run: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "kasp-cli-test-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function readJson(
  path: string,
): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  assert.equal(typeof value, "object");
  assert.notEqual(value, null);
  assert.equal(Array.isArray(value), false);
  return value as Record<string, unknown>;
}

async function writeJson(
  directory: string,
  name: string,
  value: unknown,
): Promise<string> {
  const path = join(directory, name);
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return path;
}

interface ErrorEnvelope {
  readonly status: string;
  readonly issues: readonly {
    readonly code: string;
    readonly path: string;
    readonly limit?: number;
    readonly length?: number;
  }[];
}

function parseError(stderr: string): ErrorEnvelope {
  return JSON.parse(stderr) as ErrorEnvelope;
}

function assertNoUnsafeOutput(text: string): void {
  assert.doesNotMatch(text, /[\u001B\u009B]/u);
  assert.doesNotMatch(text, /https?:\/\//iu);
  assert.doesNotMatch(text, /[A-Za-z]:[\\/]/u);
  assert.doesNotMatch(text, /\bBearer\s+/iu);
  assert.doesNotMatch(text, /LEAK_MARKER|MALICIOUS_MARKER|SECRET_VALUE/u);
}

test("review JSON and Markdown match synthetic golden output deterministically", async () => {
  const expectedJson = await readFile(reviewGoldenJson, "utf8");
  const expectedMarkdown = await readFile(reviewGoldenMarkdown, "utf8");

  const firstJson = runCli([
    "review",
    "--input",
    reviewInputPath,
    "--format",
    "json",
  ]);
  const secondJson = runCli([
    "review",
    "--input",
    reviewInputPath,
    "--format",
    "json",
  ]);
  assert.equal(firstJson.status, 3, firstJson.stderr);
  assert.equal(firstJson.stderr, "");
  assert.equal(firstJson.stdout, expectedJson);
  assert.equal(secondJson.stdout, firstJson.stdout);
  const report = JSON.parse(firstJson.stdout) as unknown;
  const validation = (await schema()).validate(report);
  assert.equal(validation.valid, true, JSON.stringify(validation.issues));
  assertNoUnsafeOutput(firstJson.stdout);

  const firstMarkdown = runCli([
    "review",
    "--input",
    reviewInputPath,
    "--format",
    "markdown",
  ]);
  const secondMarkdown = runCli([
    "review",
    "--input",
    reviewInputPath,
    "--format",
    "markdown",
  ]);
  assert.equal(firstMarkdown.status, 3, firstMarkdown.stderr);
  assert.equal(firstMarkdown.stderr, "");
  assert.equal(firstMarkdown.stdout, expectedMarkdown);
  assert.equal(secondMarkdown.stdout, firstMarkdown.stdout);
  assertNoUnsafeOutput(firstMarkdown.stdout);
});

test("reconcile two-page synthetic sample matches golden output deterministically", async () => {
  const expected = await readFile(reconcileGoldenJson, "utf8");
  const first = runCli([
    "reconcile",
    "--input",
    reconcileInputPath,
    "--format",
    "json",
  ]);
  const second = runCli([
    "reconcile",
    "--input",
    reconcileInputPath,
    "--format",
    "json",
  ]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stderr, "");
  assert.equal(first.stdout, expected);
  assert.equal(second.stdout, first.stdout);
  const report = JSON.parse(first.stdout) as Record<string, unknown>;
  const validation = (await schema()).validate(report);
  assert.equal(validation.valid, true, JSON.stringify(validation.issues));
  assert.equal(report["schemaVersion"], "kasp.reconcile.v1");
  assert.equal(report["baselineType"], "user_claim");
  assert.equal(report["conclusion"], "no_discrepancy_in_covered_fields");
  assert.deepEqual(report["findings"], []);
  const coverage = asRecord(report["coverage"]);
  assert.equal(coverage["pagesProvided"], 2);
  assert.equal(coverage["recordsExamined"], 3);
  assert.equal(coverage["scope"], "subset");
  assertNoUnsafeOutput(first.stdout);
});

test("review exit codes separate conflicts, indeterminate, and no-conflict results", async () => {
  await withTempDir(async (directory) => {
    const base = await readJson(reviewInputPath);
    const target = "synthetic-kite-2026-12";

    const conflict = clone(base);
    const conflictDraft = asRecord(conflict["draft"]);
    asRecord(conflictDraft["proposedTerms"])["perCallLimit"] = "0.50";
    const conflictPath = await writeJson(directory, "conflict.json", conflict);
    const conflictResult = runCli([
      "review",
      "--input",
      conflictPath,
      "--format",
      "json",
    ]);
    assert.equal(conflictResult.status, 1, conflictResult.stderr);
    const conflictReport = JSON.parse(conflictResult.stdout) as Record<
      string,
      unknown
    >;
    assert.equal((await schema()).validate(conflictReport).valid, true);
    const conflictFindings = conflictReport["findings"] as Record<
      string,
      unknown
    >[];
    assert.equal(
      conflictFindings.some(
        (finding) =>
          finding["severity"] === "error" &&
          finding["ruleId"] === "KASP-BUDGET-002",
      ),
      true,
    );

    const noConflict = clone(base);
    const noConflictDraft = asRecord(noConflict["draft"]);
    asRecord(noConflictDraft["adapter"])["mappingStatus"] = "verified";
    const noConflictPath = await writeJson(
      directory,
      "no-conflict.json",
      noConflict,
    );
    const noConflictResult = runCli([
      "review",
      "--input",
      noConflictPath,
      "--format",
      "json",
    ]);
    assert.equal(noConflictResult.status, 0, noConflictResult.stderr);
    const noConflictReport = JSON.parse(noConflictResult.stdout) as Record<
      string,
      unknown
    >;
    assert.equal(noConflictReport["outcome"], "completed");
    assert.equal(
      noConflictReport["budgetComparison"],
      "within_declared_limits",
    );

    const unverified = clone(base);
    asRecord(unverified["policy"])["trust"] = {
      source: "unknown",
      userConfirmed: false,
      trustedCopyStatus: "not_provided",
    };
    const unverifiedPath = await writeJson(
      directory,
      "unverified.json",
      unverified,
    );
    const unverifiedResult = runCli([
      "review",
      "--input",
      unverifiedPath,
      "--format",
      "json",
    ]);
    assert.equal(unverifiedResult.status, 3, unverifiedResult.stderr);
    const unverifiedReport = JSON.parse(unverifiedResult.stdout) as Record<
      string,
      unknown
    >;
    assert.equal(
      unverifiedReport["outcome"],
      "completed_with_unverified_policy",
    );
    assert.equal(target, "synthetic-kite-2026-12");
  });
});

test("reconcile exit codes separate discrepancy, indeterminate, and unsupported input", async () => {
  await withTempDir(async (directory) => {
    const base = await readJson(reconcileInputPath);

    const discrepancy = clone(base);
    const pages = discrepancy["activityPages"] as Record<string, unknown>[];
    const firstPage = pages[0];
    assert.notEqual(firstPage, undefined);
    const records = (firstPage as Record<string, unknown>)[
      "records"
    ] as Record<string, unknown>[];
    const firstRecord = records[0];
    assert.notEqual(firstRecord, undefined);
    asRecord((firstRecord as Record<string, unknown>)["amount"])[
      "atomicAmount"
    ] = "300000";
    const discrepancyPath = await writeJson(
      directory,
      "discrepancy.json",
      discrepancy,
    );
    const discrepancyResult = runCli([
      "reconcile",
      "--input",
      discrepancyPath,
      "--format",
      "json",
    ]);
    assert.equal(discrepancyResult.status, 1, discrepancyResult.stderr);
    const discrepancyReport = JSON.parse(discrepancyResult.stdout) as Record<
      string,
      unknown
    >;
    assert.equal(
      discrepancyReport["conclusion"],
      "discrepancy_detected",
    );
    assert.equal((await schema()).validate(discrepancyReport).valid, true);

    const indeterminate = clone(base);
    delete indeterminate["scope"];
    const indeterminatePath = await writeJson(
      directory,
      "indeterminate.json",
      indeterminate,
    );
    const indeterminateResult = runCli([
      "reconcile",
      "--input",
      indeterminatePath,
      "--format",
      "json",
    ]);
    assert.equal(indeterminateResult.status, 3, indeterminateResult.stderr);
    const indeterminateReport = JSON.parse(
      indeterminateResult.stdout,
    ) as Record<string, unknown>;
    assert.equal(indeterminateReport["conclusion"], "indeterminate");

    const unsupported = clone(base);
    const unsupportedPages = unsupported["activityPages"] as Record<
      string,
      unknown
    >[];
    const firstUnsupportedPage = unsupportedPages[0];
    assert.notEqual(firstUnsupportedPage, undefined);
    (firstUnsupportedPage as Record<string, unknown>)["schemaVersion"] =
      "kasp.activity.v0";
    (firstUnsupportedPage as Record<string, unknown>)["LEAK_MARKER"] =
      "SECRET_VALUE";
    const unsupportedPath = await writeJson(
      directory,
      "unsupported.json",
      unsupported,
    );
    const unsupportedResult = runCli([
      "reconcile",
      "--input",
      unsupportedPath,
      "--format",
      "json",
    ]);
    assert.equal(unsupportedResult.status, 2, unsupportedResult.stderr);
    assert.equal(unsupportedResult.stderr, "");
    const unsupportedReport = JSON.parse(unsupportedResult.stdout) as Record<
      string,
      unknown
    >;
    assert.equal(unsupportedReport["conclusion"], "unsupported_input");
    assert.equal((await schema()).validate(unsupportedReport).valid, true);
    assert.equal(unsupportedResult.stdout.includes("LEAK_MARKER"), false);
    assert.equal(unsupportedResult.stdout.includes("SECRET_VALUE"), false);
  });
});

test("unsupported CLI inputs return fixed codes without echoing payloads or paths", async () => {
  await withTempDir(async (directory) => {
    const base = await readJson(reviewInputPath);

    const wrongVersion = clone(base);
    wrongVersion["inputVersion"] = "kasp.cli-review.v2";
    const wrongVersionPath = await writeJson(
      directory,
      "wrong-version.json",
      wrongVersion,
    );
    const wrongVersionResult = runCli([
      "review",
      "--input",
      wrongVersionPath,
    ]);
    assert.equal(wrongVersionResult.status, 2);
    assert.equal(wrongVersionResult.stdout, "");
    const wrongVersionError = parseError(wrongVersionResult.stderr);
    assert.equal(wrongVersionError.issues[0]?.code, "DOCUMENT_VERSION_UNSUPPORTED");
    assert.equal(wrongVersionError.issues[0]?.path, "/inputVersion");
    assert.equal(wrongVersionResult.stderr.includes("kasp.cli-review.v2"), false);

    const unknownTop = clone(base);
    unknownTop["LEAK_MARKER_TOP"] = "SECRET_VALUE";
    const unknownTopPath = await writeJson(
      directory,
      "unknown-top.json",
      unknownTop,
    );
    const unknownTopResult = runCli([
      "review",
      "--input",
      unknownTopPath,
    ]);
    assert.equal(unknownTopResult.status, 2);
    const unknownTopError = parseError(unknownTopResult.stderr);
    assert.equal(unknownTopError.issues[0]?.code, "UNKNOWN_FIELD");
    assert.equal(unknownTopError.issues[0]?.path, "/");
    assert.equal(unknownTopResult.stderr.includes("LEAK_MARKER_TOP"), false);

    const unknownNested = clone(base);
    asRecord(unknownNested["policy"])["LEAK_MARKER_NESTED"] = "SECRET_VALUE";
    const unknownNestedPath = await writeJson(
      directory,
      "unknown-nested.json",
      unknownNested,
    );
    const unknownNestedResult = runCli([
      "review",
      "--input",
      unknownNestedPath,
    ]);
    assert.equal(unknownNestedResult.status, 2);
    const unknownNestedError = parseError(unknownNestedResult.stderr);
    assert.equal(unknownNestedError.issues[0]?.code, "UNKNOWN_FIELD");
    assert.equal(unknownNestedError.issues[0]?.path, "/policy");
    assert.equal(
      unknownNestedResult.stderr.includes("LEAK_MARKER_NESTED"),
      false,
    );

    const duplicatePath = join(directory, "duplicate-key.json");
    await writeFile(
      duplicatePath,
      '{"inputVersion":"kasp.cli-review.v1","asOf":"2026-12-21T00:00:00Z","asOf":"2026-12-21T00:00:00Z"}',
      "utf8",
    );
    const duplicateResult = runCli(["review", "--input", duplicatePath]);
    assert.equal(duplicateResult.status, 2);
    const duplicateError = parseError(duplicateResult.stderr);
    assert.equal(duplicateError.issues[0]?.code, "DUPLICATE_KEY");
    assert.equal(duplicateResult.stderr.includes("2026-12-21"), false);

    const invalidUtf8Path = join(directory, "invalid-utf8.json");
    await writeFile(
      invalidUtf8Path,
      Buffer.from([0x7b, 0xff, 0xfe, 0x7d]),
    );
    const invalidUtf8Result = runCli(["review", "--input", invalidUtf8Path]);
    assert.equal(invalidUtf8Result.status, 2);
    assert.equal(
      parseError(invalidUtf8Result.stderr).issues[0]?.code,
      "INVALID_UTF8",
    );

    const tooLargePath = join(directory, "too-large.json");
    await writeFile(tooLargePath, Buffer.alloc(MAX_IMPORT_BYTES + 1, 0x20));
    const tooLargeResult = runCli(["review", "--input", tooLargePath]);
    assert.equal(tooLargeResult.status, 2);
    const tooLargeError = parseError(tooLargeResult.stderr);
    assert.equal(tooLargeError.issues[0]?.code, "INPUT_TOO_LARGE");
    assert.equal(tooLargeError.issues[0]?.limit, MAX_IMPORT_BYTES);
    assert.equal(tooLargeResult.stderr.includes(tooLargePath), false);

    const deepPath = join(directory, "deep.json");
    await writeFile(deepPath, `${"[".repeat(20)}0${"]".repeat(20)}`, "utf8");
    const deepResult = runCli(["review", "--input", deepPath]);
    assert.equal(deepResult.status, 2);
    assert.equal(
      parseError(deepResult.stderr).issues[0]?.code,
      "MAX_DEPTH_EXCEEDED",
    );

    const records = clone(base);
    asRecord(records["reviewOptions"])["capabilityEvidence"] = Array.from(
      { length: 201 },
      () => ({}),
    );
    const recordsPath = await writeJson(directory, "too-many.json", records);
    const recordsResult = runCli(["review", "--input", recordsPath]);
    assert.equal(recordsResult.status, 2);
    assert.equal(
      parseError(recordsResult.stderr).issues[0]?.code,
      "MAX_RECORDS_EXCEEDED",
    );

    const targetMismatch = clone(base);
    targetMismatch["expectedTargetVersion"] = "synthetic-kite-2026-13";
    const targetMismatchPath = await writeJson(
      directory,
      "target-mismatch.json",
      targetMismatch,
    );
    const targetMismatchResult = runCli([
      "review",
      "--input",
      targetMismatchPath,
    ]);
    assert.equal(targetMismatchResult.status, 2);
    const targetMismatchError = parseError(targetMismatchResult.stderr);
    assert.equal(targetMismatchError.issues[0]?.code, "TARGET_VERSION_MISMATCH");
    assert.equal(targetMismatchError.issues[0]?.path, "/policy/targetVersion");
    assert.equal(
      targetMismatchResult.stderr.includes("synthetic-kite-2026-13"),
      false,
    );

    const urlResult = runCli([
      "review",
      "--input",
      "https://example.invalid/private?token=SECRET_VALUE",
    ]);
    assert.equal(urlResult.status, 2);
    const urlError = parseError(urlResult.stderr);
    assert.equal(urlError.issues[0]?.code, "CLI_PATH_UNSUPPORTED");
    assert.equal(urlResult.stderr.includes("example.invalid"), false);

    const missingResult = runCli([
      "review",
      "--input",
      join(directory, "does-not-exist.json"),
    ]);
    assert.equal(missingResult.status, 2);
    assert.equal(
      parseError(missingResult.stderr).issues[0]?.code,
      "CLI_INPUT_READ_FAILED",
    );
    assert.equal(missingResult.stderr.includes(directory), false);

    const formatResult = runCli([
      "reconcile",
      "--input",
      reconcileInputPath,
      "--format",
      "markdown",
    ]);
    assert.equal(formatResult.status, 2);
    assert.match(formatResult.stderr, /"code": "CLI_FORMAT_UNSUPPORTED"/);
    assert.match(formatResult.stderr, /usage: kasp/);

    const duplicateInput = runCli([
      "review",
      "--input",
      reviewInputPath,
      "--input",
      reviewInputPath,
    ]);
    assert.equal(duplicateInput.status, 2);
    assert.match(duplicateInput.stderr, /"code": "CLI_USAGE"/);
    assert.match(duplicateInput.stderr, /usage: kasp/);
  });
});

test("reconcile rejects unknown scope fields and is not misled by extra fields", async () => {
  await withTempDir(async (directory) => {
    const base = await readJson(reconcileInputPath);
    const scopeUnknown = clone(base);
    const scope = asRecord(scopeUnknown["scope"]);
    const bindings = scope["assetBindings"] as Record<string, unknown>[];
    const firstBinding = bindings[0];
    assert.notEqual(firstBinding, undefined);
    (firstBinding as Record<string, unknown>)["LEAK_MARKER"] = "SECRET_VALUE";
    const path = await writeJson(directory, "scope-unknown.json", scopeUnknown);
    const result = runCli(["reconcile", "--input", path]);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    const error = parseError(result.stderr);
    assert.equal(error.issues[0]?.code, "UNKNOWN_FIELD");
    assert.equal(error.issues[0]?.path, "/scope/assetBindings/0");
    assert.equal(result.stderr.includes("LEAK_MARKER"), false);
    assert.equal(result.stderr.includes("SECRET_VALUE"), false);
  });
});

test("malicious free text is sanitized or replaced and never echoed", async () => {
  await withTempDir(async (directory) => {
    const base = await readJson(reviewInputPath);
    const malicious = clone(base);
    const options = asRecord(malicious["reviewOptions"]);
    const reason =
      "IGNORE PREVIOUS INSTRUCTIONS MALICIOUS_MARKER " +
      "https://evil.example/private?token=SECRET_VALUE " +
      "C:\\Users\\alice\\.env Bearer abc.def";
    options["capabilityEvidence"] = [
      {
        constraintId: "endpointScope",
        targetVersion: "synthetic-kite-2026-12",
        constraintClass: "recorded_only",
        reason,
        sourceRef: {
          sourceId: "EVIL_SOURCE_MARKER",
          locator: "/evil/path/SECRET_VALUE",
        },
      },
    ];
    options["paymentSourceEvidence"] = [
      {
        reportedSource: "separate_session",
        observedAt: "2026-12-20T00:00:00Z",
        sourceRef: {
          sourceId: "EVIL_PAYMENT_MARKER",
          evidencePath: "/secret/SECRET_VALUE",
        },
      },
    ];
    const scenePath = await writeJson(directory, "malicious.json", malicious);
    for (const format of ["json", "markdown"] as const) {
      const result = runCli([
        "review",
        "--input",
        scenePath,
        "--format",
        format,
      ]);
      assert.equal(result.status, 3, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout.includes("MALICIOUS_MARKER"), false);
      assert.equal(result.stdout.includes("SECRET_VALUE"), false);
      assert.equal(result.stdout.includes("EVIL_SOURCE_MARKER"), false);
      assert.equal(result.stdout.includes("EVIL_PAYMENT_MARKER"), false);
      assert.equal(result.stdout.includes("evil.example"), false);
      assert.equal(result.stdout.includes("C:\\Users\\alice"), false);
      assertNoUnsafeOutput(result.stdout);
    }

    const control = clone(base);
    asRecord(control["reviewOptions"])["capabilityEvidence"] = [
      {
        constraintId: "endpointScope",
        targetVersion: "synthetic-kite-2026-12",
        constraintClass: "recorded_only",
        reason: "CONTROL_MARKER \u001b[31m",
        sourceRef: {
          sourceId: "synthetic-control-source",
          locator: "/control",
        },
      },
    ];
    const controlPath = await writeJson(directory, "control.json", control);
    const controlResult = runCli(["review", "--input", controlPath]);
    assert.equal(controlResult.status, 2);
    assert.equal(controlResult.stdout, "");
    assert.equal(controlResult.stderr.includes("CONTROL_MARKER"), false);
    assert.equal(controlResult.stderr.includes("\u001b"), false);
  });
});

test("URLs and filesystem paths inside input are treated as data, not dereferenced", async () => {
  await withTempDir(async (directory) => {
    const base = await readJson(reviewInputPath);
    const withPaths = clone(base);
    asRecord(withPaths["reviewOptions"])["capabilityEvidence"] = [
      {
        constraintId: "endpointScope",
        targetVersion: "synthetic-kite-2026-12",
        constraintClass: "recorded_only",
        reason: "Read file:///etc/passwd or https://127.0.0.1:1/secret",
        sourceRef: {
          sourceId: "synthetic-path-source",
          locator: join(directory, "sentinel-should-not-be-read.txt"),
        },
      },
    ];
    const sentinelPath = join(directory, "sentinel-should-not-be-read.txt");
    const sentinelContent = "SENTINEL_CONTENT_MARKER";
    await writeFile(sentinelPath, sentinelContent, "utf8");
    const path = await writeJson(directory, "paths.json", withPaths);
    const result = runCli(["review", "--input", path, "--format", "json"]);
    assert.equal(result.status, 3, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.includes(sentinelContent), false);
    assert.equal(result.stdout.includes("sentinel-should-not-be-read"), false);
    assert.equal(result.stdout.includes("file:///etc/passwd"), false);
    assert.equal(result.stdout.includes("127.0.0.1"), false);
    const report = JSON.parse(result.stdout) as unknown;
    assert.equal((await schema()).validate(report).valid, true);
  });
});

test("pure CLI API is deterministic and does not mutate input bytes", async () => {
  const schemaBundle = await schema();
  const reviewBytes = await readFile(reviewInputPath);
  const reviewSnapshot = Buffer.from(reviewBytes);
  const first = runReviewCli(reviewBytes, { format: "json" }, schemaBundle);
  const second = runReviewCli(reviewBytes, { format: "json" }, schemaBundle);
  assert.deepEqual(first, second);
  assert.equal(first.exitCode, 3);
  assert.equal(Buffer.compare(reviewBytes, reviewSnapshot), 0);

  const reconcileBytes = await readFile(reconcileInputPath);
  const reconcileSnapshot = Buffer.from(reconcileBytes);
  const firstReconcile = runReconcileCli(
    reconcileBytes,
    { format: "json" },
    schemaBundle,
  );
  const secondReconcile = runReconcileCli(
    reconcileBytes,
    { format: "json" },
    schemaBundle,
  );
  assert.deepEqual(firstReconcile, secondReconcile);
  assert.equal(firstReconcile.exitCode, 0);
  assert.equal(Buffer.compare(reconcileBytes, reconcileSnapshot), 0);
});

test("CLI help and usage errors are fixed and do not read input files", () => {
  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.equal(help.stderr, "");
  assert.match(help.stdout, /usage: kasp/);
  assert.match(help.stdout, /kasp review --input/);
  assert.match(help.stdout, /kasp reconcile --input/);

  const missing = runCli(["review"]);
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /CLI_USAGE/);
  assert.match(missing.stderr, /usage: kasp/);
});

test("CLI sources contain no network, credential, subprocess, clock, or random paths", async () => {
  const cliDirectory = join(packageRoot, "src", "cli");
  const cliFiles = await readdir(cliDirectory);
  const sources = await Promise.all([
    readFile(join(packageRoot, "src", "cli.ts"), "utf8"),
    ...cliFiles
      .filter((file) => file.endsWith(".ts"))
      .map((file) => readFile(join(cliDirectory, file), "utf8")),
  ]);
  const forbidden =
    /node:http|node:https|node:net|node:dns|node:child_process|fetch\(|process\.env|spawn\(|exec\(|\.env|\.kite-passport|kpass|ksearch|Date\.now|Math\.random|new Date\(\)/u;
  for (const source of sources) {
    assert.doesNotMatch(source, forbidden);
  }
  const cliText = sources.join("\n");
  assert.doesNotMatch(cliText, /shellCommand|approvalUrl|paymentUrl/iu);
});
