import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { loadSchemaBundle } from "../src/schema.js";
import { findPackageRoot } from "../src/paths.js";

const packageRoot = findPackageRoot();
const schemaPath = join(packageRoot, "schemas", "v1", "kasp.schema.json");

test("schema file declares exact v1 IDs for all D1 document types", async () => {
  const schema = JSON.parse(await readFile(schemaPath, "utf8")) as {
    $id?: unknown;
    oneOf?: unknown;
    $defs?: Record<string, unknown>;
  };
  assert.equal(schema.$id, "https://kasp.local/schemas/v1/kasp.schema.json");
  assert.equal(Array.isArray(schema.oneOf), true);
  const defs = schema.$defs ?? {};
  for (const definition of [
    "policy",
    "serviceQuote",
    "draft",
    "approvalOfficial",
    "approvalClaim",
    "activityPage",
    "reviewReport",
    "reconcileReport",
  ]) {
    assert.ok(definition in defs, `missing schema definition: ${definition}`);
  }
});

test("schema never admits executable payment or shell fields", async () => {
  const raw = await readFile(schemaPath, "utf8");
  assert.doesNotMatch(raw, /"(?:approvalUrl|paymentUrl|shellCommand|privateKey)"/i);
});

test("CLI validates fixtures and exits nonzero for an unknown command", async () => {
  const cli = join(packageRoot, "dist", "src", "cli.js");
  const valid = spawnSync(process.execPath, [cli, "validate-fixtures"], {
    cwd: packageRoot,
    encoding: "utf8",
  });
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /fixtures passed/);
  assert.doesNotMatch(valid.stdout, /\b(?:shellCommand|approvalUrl|paymentUrl)\b/i);

  const unknown = spawnSync(process.execPath, [cli, "frobnicate"], {
    cwd: packageRoot,
    encoding: "utf8",
  });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /CLI_USAGE/);
  assert.match(unknown.stderr, /usage: kasp/);
});

test("loading the package has no filesystem writes or network imports", async () => {
  const schema = await loadSchemaBundle(packageRoot);
  assert.equal(typeof schema.validate, "function");
  const source = await readFile(join(packageRoot, "src", "schema.ts"), "utf8");
  assert.doesNotMatch(source, /node:http|node:https|node:net|fetch\(/);
});
