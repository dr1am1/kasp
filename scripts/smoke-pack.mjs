import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tempBase = mkdtempSync(join(tmpdir(), "kasp-pack-smoke-"));
if (resolve(tempBase).startsWith(`${repoRoot}${sep}`)) {
  throw new Error("Smoke test directory must be outside the repository.");
}

const npmExecPath = process.env.npm_execpath;
const baseEnv = { ...process.env };

function runNpm(args, cwd, env = baseEnv) {
  const command =
    npmExecPath !== undefined && existsSync(npmExecPath)
      ? {
          file: process.execPath,
          args: [npmExecPath, ...args],
          options: { cwd, env, encoding: "utf8" },
        }
      : {
          file: process.platform === "win32" ? "npm.cmd" : "npm",
          args,
          options: {
            cwd,
            env,
            encoding: "utf8",
            shell: process.platform === "win32",
          },
        };
  const result = spawnSync(command.file, command.args, {
    ...command.options,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `npm ${args[0]} failed with status ${result.status ?? -1}`,
    );
  }
  return typeof result.stdout === "string" ? result.stdout : "";
}

function runtimeEnv(homeDir, tempDir) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: homeDir,
    USERPROFILE: homeDir,
    TEMP: tempDir,
    TMP: tempDir,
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

function listFiles(root) {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        const stat = statSync(full);
        files.push({
          path: relative(root, full).split(sep).join("/"),
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  };
  walk(root);
  return files.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

try {
  process.stdout.write("KASP npm pack smoke test\n");
  const packDir = join(tempBase, "pack");
  const npmCacheDir = join(tempBase, "npm-cache");
  const prepareDir = join(tempBase, "consumer-prepare");
  const consumerDir = join(tempBase, "consumer");
  const homeDir = join(tempBase, "home");
  const runtimeTempDir = join(tempBase, "tmp");
  mkdirSync(packDir);
  mkdirSync(npmCacheDir);
  mkdirSync(prepareDir);
  mkdirSync(consumerDir);
  mkdirSync(homeDir);
  mkdirSync(runtimeTempDir);
  assert(
    readdirSync(npmCacheDir).length === 0,
    "isolated npm cache must start empty",
  );
  const cacheEnv = {
    ...baseEnv,
    npm_config_cache: npmCacheDir,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
  };
  const prepEnv = {
    ...cacheEnv,
    npm_config_offline: "false",
  };

  process.stdout.write(
    "phase=dependency_preparation: empty isolated npm cache, npm pack, online metadata/tarball warm-up, offline tarball install\n",
  );
  const packOutput = runNpm(
    ["pack", "--json", "--pack-destination", packDir],
    repoRoot,
    prepEnv,
  );
  let filename;
  let packedFiles = [];
  try {
    const parsed = JSON.parse(packOutput);
    filename = Array.isArray(parsed) ? parsed[0]?.filename : undefined;
    const files = Array.isArray(parsed)
      ? parsed[0]?.files
      : undefined;
    if (Array.isArray(files)) {
      packedFiles = files
        .map((entry) => entry?.path)
        .filter((path) => typeof path === "string");
    }
  } catch {
    filename = packOutput
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .pop();
  }
  assert(
    typeof filename === "string" && filename.endsWith(".tgz"),
    "npm pack did not return a tarball filename",
  );
  const tarballPath = join(packDir, basename(filename));
  assert(existsSync(tarballPath), "packed tarball is missing");
  if (packedFiles.length > 0) {
    assert(
      !packedFiles.some(
        (path) =>
          path === "debug.log" ||
          path.startsWith("reports/") ||
          path.startsWith("node_modules/") ||
          path.endsWith(".tgz"),
      ),
      "packed tarball contains generated or unintended files",
    );
    assert(
      packedFiles.includes("dist/src/cli.js") &&
        packedFiles.includes("fixtures/cli/v1/reconcile-input.json"),
      "packed tarball is missing CLI or synthetic fixture files",
    );
  }

  const writeConsumerPackage = (directory, name) => {
    writeFileSync(
      join(directory, "package.json"),
      `${JSON.stringify(
        {
          name,
          version: "0.0.0",
          private: true,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  };
  writeConsumerPackage(prepareDir, "kasp-pack-smoke-prepare");
  runNpm(
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      tarballPath,
    ],
    prepareDir,
    prepEnv,
  );
  assert(
    existsSync(join(prepareDir, "node_modules", "@kasp", "cli", "package.json")),
    "preparation install did not install @kasp/cli",
  );
  assert(
    existsSync(join(npmCacheDir, "_cacache")),
    "dependency preparation did not populate the isolated npm cache",
  );
  rmSync(prepareDir, { recursive: true, force: true });

  writeConsumerPackage(consumerDir, "kasp-pack-smoke-consumer");
  runNpm(
    [
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      tarballPath,
    ],
    consumerDir,
    cacheEnv,
  );
  process.stdout.write(
    "PASS fresh npm cache warm-up and offline install into a clean consumer\n",
  );

  const installedDir = join(consumerDir, "node_modules", "@kasp", "cli");
  const installedPackage = JSON.parse(
    readFileSync(join(installedDir, "package.json"), "utf8"),
  );
  const binRelative = installedPackage.bin?.kasp;
  assert(
    typeof binRelative === "string" && binRelative.length > 0,
    "installed package does not expose bin.kasp",
  );
  const binPath = resolve(installedDir, binRelative);
  assert(
    existsSync(binPath),
    "installed bin target is missing",
  );
  const binShim = join(
    consumerDir,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "kasp.cmd" : "kasp",
  );
  assert(existsSync(binShim), "installed .bin shim is missing");

  process.stdout.write(
    "phase=runtime: installed bin with clean env and no network/subprocess preload\n",
  );
  const markerPath = join(tempBase, "denied.marker");
  const preloadPath = join(tempBase, "deny-network.mjs");
  writeFileSync(
    preloadPath,
    `import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import dns from "node:dns";
import childProcess from "node:child_process";
const marker = ${JSON.stringify(markerPath)};
function deny() {
  try { fs.writeFileSync(marker, "denied\\n"); } catch {}
  throw new Error("KASP_SMOKE_NETWORK_DENIED");
}
function patch(target, names) {
  for (const name of names) {
    try { target[name] = deny; } catch {}
  }
}
patch(http, ["request", "get"]);
patch(https, ["request", "get"]);
patch(net, ["connect", "createConnection"]);
if (net.Socket && net.Socket.prototype) {
  try { net.Socket.prototype.connect = deny; } catch {}
}
patch(dns, ["lookup", "resolve", "resolve4", "resolve6", "resolveAny", "reverse"]);
if (dns.promises) {
  patch(dns.promises, ["lookup", "resolve", "resolve4", "resolve6", "resolveAny", "reverse"]);
}
patch(childProcess, ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]);
if (typeof globalThis.fetch === "function") globalThis.fetch = deny;
if (typeof globalThis.WebSocket === "function") globalThis.WebSocket = deny;
`,
    "utf8",
  );
  const cleanRuntimeEnv = runtimeEnv(homeDir, runtimeTempDir);

  function runInstalled(args) {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(preloadPath).href,
        binPath,
        ...args,
      ],
      {
        cwd: consumerDir,
        env: cleanRuntimeEnv,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    if (result.error) throw result.error;
    return {
      status: result.status ?? -1,
      stdout: typeof result.stdout === "string" ? result.stdout : "",
      stderr: typeof result.stderr === "string" ? result.stderr : "",
    };
  }

  const snapshotBefore = listFiles(consumerDir);
  const fixtureRoot = join(installedDir, "fixtures");
  const validate = runInstalled(["validate-fixtures"]);
  assert(validate.status === 0, "installed validate-fixtures failed");
  assert(
    validate.stdout.includes("fixtures passed"),
    "installed validate-fixtures did not report fixtures",
  );
  assert(validate.stderr === "", "installed validate-fixtures wrote stderr");

  const reviewPath = join(fixtureRoot, "cli", "v1", "review-input.json");
  const reconcilePath = join(
    fixtureRoot,
    "cli",
    "v1",
    "reconcile-input.json",
  );
  const expectedReviewJson = readFileSync(
    join(fixtureRoot, "review", "v1", "synthetic-review.report.json"),
    "utf8",
  );
  const expectedReviewMarkdown = readFileSync(
    join(fixtureRoot, "review", "v1", "synthetic-review.report.md"),
    "utf8",
  );
  const expectedReconcile = readFileSync(
    join(fixtureRoot, "cli", "v1", "reconcile-report.json"),
    "utf8",
  );

  const reviewJson = runInstalled([
    "review",
    "--input",
    reviewPath,
    "--format",
    "json",
  ]);
  const reviewJsonAgain = runInstalled([
    "review",
    "--input",
    reviewPath,
    "--format",
    "json",
  ]);
  assert(reviewJson.status === 3, "installed review JSON exit code mismatch");
  assert(reviewJson.stderr === "", "installed review JSON wrote stderr");
  assert(
    reviewJson.stdout === expectedReviewJson,
    "installed review JSON output mismatch",
  );
  assert(
    reviewJsonAgain.stdout === reviewJson.stdout,
    "installed review JSON is not deterministic",
  );

  const reviewMarkdown = runInstalled([
    "review",
    "--input",
    reviewPath,
    "--format",
    "markdown",
  ]);
  const reviewMarkdownAgain = runInstalled([
    "review",
    "--input",
    reviewPath,
    "--format",
    "markdown",
  ]);
  assert(
    reviewMarkdown.status === 3,
    "installed review Markdown exit code mismatch",
  );
  assert(
    reviewMarkdown.stderr === "",
    "installed review Markdown wrote stderr",
  );
  assert(
    reviewMarkdown.stdout === expectedReviewMarkdown,
    "installed review Markdown output mismatch",
  );
  assert(
    reviewMarkdownAgain.stdout === reviewMarkdown.stdout,
    "installed review Markdown is not deterministic",
  );

  const reconcile = runInstalled([
    "reconcile",
    "--input",
    reconcilePath,
    "--format",
    "json",
  ]);
  const reconcileAgain = runInstalled([
    "reconcile",
    "--input",
    reconcilePath,
    "--format",
    "json",
  ]);
  assert(reconcile.status === 0, "installed reconcile exit code mismatch");
  assert(reconcile.stderr === "", "installed reconcile wrote stderr");
  assert(
    reconcile.stdout === expectedReconcile,
    "installed reconcile output mismatch",
  );
  assert(
    reconcileAgain.stdout === reconcile.stdout,
    "installed reconcile is not deterministic",
  );

  const invalidPath = join(tempBase, "invalid-version.json");
  const invalidSource = readFileSync(reviewPath, "utf8").replace(
    '"kasp.cli-review.v1"',
    '"kasp.cli-review.v9"',
  );
  writeFileSync(invalidPath, invalidSource, "utf8");
  const invalid = runInstalled(["review", "--input", invalidPath]);
  assert(invalid.status === 2, "invalid version did not exit 2");
  assert(invalid.stdout === "", "invalid version wrote stdout");
  assert(
    invalid.stderr.includes("DOCUMENT_VERSION_UNSUPPORTED"),
    "invalid version error code missing",
  );
  assert(
    !invalid.stderr.includes("kasp.cli-review.v9"),
    "invalid version leaked raw value",
  );
  assert(
    !invalid.stderr.includes(tempBase),
    "invalid version leaked an absolute path",
  );

  const url = runInstalled([
    "review",
    "--input",
    "https://example.invalid/private?token=SECRET",
  ]);
  assert(url.status === 2, "URL-shaped input path did not exit 2");
  assert(url.stdout === "", "URL-shaped input path wrote stdout");
  assert(
    url.stderr.includes("CLI_PATH_UNSUPPORTED"),
    "URL-shaped input path error code missing",
  );
  assert(
    !url.stderr.includes("example.invalid"),
    "URL-shaped input path was echoed",
  );

  assert(
    !existsSync(markerPath),
    "installed runtime attempted network, DNS, or subprocess access",
  );
  const snapshotAfter = listFiles(consumerDir);
  assert(
    JSON.stringify(snapshotAfter) === JSON.stringify(snapshotBefore),
    "installed runtime wrote files inside the consumer directory",
  );

  process.stdout.write(
    "PASS validate-fixtures; review json; review markdown; reconcile json; negative cases\n",
  );
  process.stdout.write(
    "PASS deterministic output, expected exit codes, no network/subprocess, no consumer writes\n",
  );
  process.stdout.write("PASS dependency preparation and runtime phases separated\n");
} finally {
  if (process.env.KASP_SMOKE_KEEP === "1") {
    process.stdout.write(`kept smoke directory: ${tempBase}\n`);
  } else {
    rmSync(tempBase, { recursive: true, force: true });
  }
}
