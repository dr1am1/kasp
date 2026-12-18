import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import {
  DOCUMENT_VERSIONS,
  PROJECT_VERSION,
  SCHEMA_FAMILY,
  SCHEMA_REVISION,
  SOURCE_LOCK_VERSION,
  readLockedSources,
  readVersionManifest,
} from "../src/version.js";
import { findPackageRoot } from "../src/paths.js";

const packageRoot = findPackageRoot();

test("runtime version constants match VERSION.json", async () => {
  const manifest = await readVersionManifest(packageRoot);
  assert.equal(manifest.projectVersion, PROJECT_VERSION);
  assert.equal(manifest.schemaFamily, SCHEMA_FAMILY);
  assert.equal(manifest.schemaRevision, SCHEMA_REVISION);
  assert.equal(manifest.sourceLockVersion, SOURCE_LOCK_VERSION);
  assert.deepEqual(manifest.documentVersions, {
    policy: DOCUMENT_VERSIONS.policy,
    service_quote: DOCUMENT_VERSIONS.serviceQuote,
    draft: DOCUMENT_VERSIONS.draft,
    approval_baseline: DOCUMENT_VERSIONS.approvalBaseline,
    activity_page: DOCUMENT_VERSIONS.activityPage,
    review_report: DOCUMENT_VERSIONS.reviewReport,
    reconcile_report: DOCUMENT_VERSIONS.reconcileReport,
  });
});

test("package and version manifest agree on the Node 22 constraint", async () => {
  const packageJson = JSON.parse(
    await readFile(join(packageRoot, "package.json"), "utf8"),
  ) as {
    version?: unknown;
    type?: unknown;
    engines?: { node?: unknown };
  };
  const manifest = await readVersionManifest(packageRoot);
  assert.equal(packageJson.type, "module");
  assert.equal(packageJson.version, manifest.projectVersion);
  assert.equal(packageJson.engines?.node, manifest.node);
  assert.match(manifest.node, /^>=22 <23$/);
});

test("source lock records assumptions and performs no network lookup", async () => {
  const lock = await readLockedSources(packageRoot);
  assert.equal(typeof lock, "object");
  const record = lock as Record<string, unknown>;
  assert.equal(record["lockVersion"], SOURCE_LOCK_VERSION);
  assert.equal(
    (record["reviewBaseline"] as Record<string, unknown>)["mode"],
    "offline_snapshot_from_coordination_plan",
  );
  assert.deepEqual(record["runtimeAssumptions"], [
    "A-01",
    "A-02",
    "A-03",
    "A-04",
    "A-05",
    "A-06",
    "A-07",
    "A-08",
    "A-09",
  ]);
});

