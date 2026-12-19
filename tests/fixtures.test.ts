import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  loadFixtureManifest,
  parseFixtureManifest,
  validateFixtures,
} from "../src/fixtures.js";
import { loadSchemaBundle } from "../src/schema.js";
import { findPackageRoot } from "../src/paths.js";

const packageRoot = findPackageRoot();

test("fixture manifest declares synthetic data and bounded entries", async () => {
  const manifest = await loadFixtureManifest(packageRoot);
  assert.equal(manifest.provenance, "synthetic");
  assert.equal(manifest.containsRealAccountData, false);
  assert.equal(manifest.schemaRevision, "1.0.0");
  assert.ok(manifest.fixtures.length >= 2);
});

test("fixture manifest rejects duplicate paths and non-synthetic provenance", () => {
  const base = {
    manifestVersion: "kasp.fixtures/1",
    schemaRevision: "1.0.0",
    containsRealAccountData: false,
    fixtures: [
      { file: "valid/a.json", documentKind: "policy", expected: "valid" },
      { file: "valid/a.json", documentKind: "policy", expected: "valid" },
    ],
  };
  assert.throws(
    () => parseFixtureManifest({ ...base, provenance: "synthetic" }),
    /duplicate fixture path/,
  );
  assert.throws(
    () => parseFixtureManifest({ ...base, provenance: "public", fixtures: [] }),
    /synthetic provenance/,
  );
  assert.throws(
    () =>
      parseFixtureManifest({
        ...base,
        provenance: "synthetic",
        fixtures: [
          {
            file: "valid/a.json",
            documentKind: "policy",
            expected: "invalid",
            expectedMoneyError: "not a code",
          },
        ],
      }),
    /expectedMoneyError is invalid/,
  );
});

test("all declared valid fixtures pass and invalid ones fail as expected", async () => {
  const schema = await loadSchemaBundle(packageRoot);
  const results = await validateFixtures(packageRoot, schema);
  const failures = results.filter((result) => !result.passed);
  assert.deepEqual(failures, []);
});

test("fixture loader rejects traversal outside the fixture root", async () => {
  const root = await mkdtemp(join(tmpdir(), "kasp-fixture-"));
  try {
    await cp(join(packageRoot, "schemas"), join(root, "schemas"), {
      recursive: true,
    });
    await cp(join(packageRoot, "fixtures"), join(root, "fixtures"), {
      recursive: true,
    });
    await cp(
      join(packageRoot, "VERSION.json"),
      join(root, "VERSION.json"),
    );
    const manifestPath = join(root, "fixtures", "v1", "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      fixtures: unknown[];
    };
    manifest.fixtures.push({
      file: "../../VERSION.json",
      documentKind: "policy",
      expected: "invalid",
    });
    await writeFile(manifestPath, JSON.stringify(manifest), "utf8");

    await assert.rejects(
      () => loadFixtureManifest(root),
      /unsafe fixture path/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fixture loader rejects environment and Passport paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "kasp-fixture-"));
  try {
    await cp(join(packageRoot, "fixtures"), join(root, "fixtures"), {
      recursive: true,
    });
    const manifestPath = join(root, "fixtures", "v1", "manifest.json");
    for (const file of [".env.local", ".kite-passport/session.json"]) {
      const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
        fixtures: unknown[];
      };
      manifest.fixtures.push({
        file,
        documentKind: "policy",
        expected: "invalid",
      });
      await writeFile(manifestPath, JSON.stringify(manifest), "utf8");
      await assert.rejects(
        () => loadFixtureManifest(root),
        /unsafe fixture path/,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

