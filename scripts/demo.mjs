import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = join(repoRoot, "dist", "src", "cli.js");
if (!existsSync(cliPath)) {
  throw new Error("Run npm run build before the demo.");
}

function runtimeEnv() {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: tmpdir(),
    USERPROFILE: tmpdir(),
    TEMP: tmpdir(),
    TMP: tmpdir(),
  };
  if (process.platform === "win32") {
    env.SystemRoot = process.env.SystemRoot ?? "C:\\Windows";
    env.SystemDrive = process.env.SystemDrive ?? "C:";
    env.ComSpec =
      process.env.ComSpec ?? "C:\\Windows\\System32\\cmd.exe";
    env.PATHEXT = process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
    env.WINDIR = process.env.WINDIR ?? "C:\\Windows";
  }
  return env;
}

function runCli(args) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env: runtimeEnv(),
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return {
    status: result.status ?? -1,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
  };
}

function readText(relativePath) {
  return readFileSync(join(repoRoot, relativePath), "utf8");
}

const { loadSchemaBundle } = await import(
  pathToFileURL(join(repoRoot, "dist", "src", "schema.js")).href
);
const schema = await loadSchemaBundle(repoRoot);
const reportsDir = join(repoRoot, "reports");
mkdirSync(reportsDir, { recursive: true });

const cases = [
  {
    name: "review json",
    args: [
      "review",
      "--input",
      "fixtures/cli/v1/review-input.json",
      "--format",
      "json",
    ],
    expectedExit: 3,
    output: "reports/review.report.json",
    golden: "fixtures/review/v1/synthetic-review.report.json",
    validateSchema: true,
  },
  {
    name: "review markdown",
    args: [
      "review",
      "--input",
      "fixtures/cli/v1/review-input.json",
      "--format",
      "markdown",
    ],
    expectedExit: 3,
    output: "reports/review.report.md",
    golden: "fixtures/review/v1/synthetic-review.report.md",
    validateSchema: false,
  },
  {
    name: "reconcile json",
    args: [
      "reconcile",
      "--input",
      "fixtures/cli/v1/reconcile-input.json",
      "--format",
      "json",
    ],
    expectedExit: 0,
    output: "reports/reconcile.report.json",
    golden: "fixtures/cli/v1/reconcile-report.json",
    validateSchema: true,
  },
];

process.stdout.write(
  "KASP synthetic end-to-end demo (all samples are synthetic; no real accounts, credentials, or network)\n",
);
for (const item of cases) {
  const first = runCli(item.args);
  const second = runCli(item.args);
  if (first.status !== item.expectedExit) {
    throw new Error(`${item.name}: unexpected exit code ${first.status}`);
  }
  if (first.stderr !== "") {
    throw new Error(`${item.name}: unexpected stderr`);
  }
  if (first.stdout !== second.stdout) {
    throw new Error(`${item.name}: output is not deterministic`);
  }
  if (first.stdout !== readText(item.golden)) {
    throw new Error(`${item.name}: output does not match the synthetic golden`);
  }
  if (item.validateSchema) {
    const validation = schema.validate(JSON.parse(first.stdout));
    if (!validation.valid) {
      throw new Error(`${item.name}: report failed schema validation`);
    }
  }
  const outputPath = join(repoRoot, item.output);
  writeFileSync(outputPath, first.stdout, "utf8");
  process.stdout.write(
    `PASS ${item.name}: exit=${first.status} bytes=${Buffer.byteLength(first.stdout, "utf8")} ` +
      `schema=${item.validateSchema ? "valid" : "n/a"} wrote=${relative(repoRoot, outputPath)}\n`,
  );
}
