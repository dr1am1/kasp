import { readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

import type { SchemaBundle, SchemaIssue } from "./schema.js";

export interface FixtureEntry {
  file: string;
  documentKind: string;
  expected: "valid" | "invalid";
  expectedIssueKeyword?: string;
}

export interface FixtureManifest {
  manifestVersion: "kasp.fixtures/1";
  schemaRevision: string;
  provenance: "synthetic";
  containsRealAccountData: false;
  fixtures: FixtureEntry[];
}

export interface FixtureResult {
  file: string;
  expected: FixtureEntry["expected"];
  actual: "valid" | "invalid";
  passed: boolean;
  issues: SchemaIssue[];
}

const FORBIDDEN_SEGMENTS = new Set([".git", ".env", ".kite-passport"]);
const MAX_FIXTURES = 64;
const MAX_FIXTURE_BYTES = 128 * 1024;

function isSafeFixturePath(fixturesRoot: string, file: string): boolean {
  if (!file.endsWith(".json") || file.includes("\\") || file.startsWith("/")) {
    return false;
  }
  if (
    file.split("/").some(
      (segment) =>
        FORBIDDEN_SEGMENTS.has(segment) || segment.startsWith(".env."),
    )
  ) {
    return false;
  }
  const target = resolve(fixturesRoot, file);
  const rel = relative(fixturesRoot, target);
  return rel !== "" && !rel.startsWith("..") && !rel.includes(":");
}

export function parseFixtureManifest(value: unknown): FixtureManifest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("fixture manifest must be an object");
  }
  const record = value as Record<string, unknown>;
  if (record["manifestVersion"] !== "kasp.fixtures/1") {
    throw new TypeError("unsupported fixture manifest version");
  }
  if (record["provenance"] !== "synthetic") {
    throw new TypeError("fixture manifest must declare synthetic provenance");
  }
  if (record["containsRealAccountData"] !== false) {
    throw new TypeError("fixture manifest must exclude real account data");
  }
  if (typeof record["schemaRevision"] !== "string") {
    throw new TypeError("fixture manifest requires a schemaRevision");
  }
  if (!Array.isArray(record["fixtures"]) || record["fixtures"].length > MAX_FIXTURES) {
    throw new TypeError(`fixtures must be an array of at most ${MAX_FIXTURES} entries`);
  }

  const seen = new Set<string>();
  const fixtures: FixtureEntry[] = record["fixtures"].map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new TypeError(`fixtures[${index}] must be an object`);
    }
    const fixture = entry as Record<string, unknown>;
    const file = fixture["file"];
    const documentKind = fixture["documentKind"];
    const expected = fixture["expected"];
    const expectedIssueKeyword = fixture["expectedIssueKeyword"];

    if (typeof file !== "string" || file.length > 256) {
      throw new TypeError(`fixtures[${index}].file must be a bounded string`);
    }
    if (seen.has(file)) {
      throw new TypeError(`duplicate fixture path: ${file}`);
    }
    seen.add(file);
    if (typeof documentKind !== "string" || documentKind.length > 64) {
      throw new TypeError(`fixtures[${index}].documentKind must be a bounded string`);
    }
    if (expected !== "valid" && expected !== "invalid") {
      throw new TypeError(`fixtures[${index}].expected must be valid or invalid`);
    }
    if (
      expectedIssueKeyword !== undefined &&
      (typeof expectedIssueKeyword !== "string" ||
        !/^[a-z][A-Za-z0-9_]{0,31}$/.test(expectedIssueKeyword))
    ) {
      throw new TypeError(`fixtures[${index}].expectedIssueKeyword is invalid`);
    }
    return {
      file,
      documentKind,
      expected,
      ...(expectedIssueKeyword === undefined ? {} : { expectedIssueKeyword }),
    };
  });

  return {
    manifestVersion: "kasp.fixtures/1",
    schemaRevision: record["schemaRevision"] as string,
    provenance: "synthetic",
    containsRealAccountData: false,
    fixtures,
  };
}

export async function loadFixtureManifest(packageRoot: string): Promise<FixtureManifest> {
  const fixtureRoot = join(packageRoot, "fixtures", "v1");
  const raw = JSON.parse(
    await readFile(join(fixtureRoot, "manifest.json"), "utf8"),
  ) as unknown;
  const manifest = parseFixtureManifest(raw);
  for (const fixture of manifest.fixtures) {
    if (!isSafeFixturePath(fixtureRoot, fixture.file)) {
      throw new TypeError(`unsafe fixture path: ${fixture.file}`);
    }
  }
  return manifest;
}

export async function validateFixtures(
  packageRoot: string,
  schema: SchemaBundle,
): Promise<FixtureResult[]> {
  const fixtureRoot = join(packageRoot, "fixtures", "v1");
  const manifest = await loadFixtureManifest(packageRoot);
  if (manifest.schemaRevision !== (await schemaRevision(packageRoot))) {
    throw new TypeError("fixture schemaRevision does not match VERSION.json");
  }

  const results: FixtureResult[] = [];
  for (const fixture of manifest.fixtures) {
    const path = join(fixtureRoot, fixture.file);
    const raw = await readFile(path);
    if (raw.byteLength > MAX_FIXTURE_BYTES) {
      throw new TypeError(`fixture exceeds size limit: ${fixture.file}`);
    }
    const value = JSON.parse(raw.toString("utf8")) as unknown;
    const validation = schema.validate(value);
    const actual = validation.valid ? "valid" : "invalid";
    const keywordMatched =
      fixture.expected === "invalid" && fixture.expectedIssueKeyword !== undefined
        ? validation.issues.some(
            (issue) =>
              issue.keyword === fixture.expectedIssueKeyword?.replaceAll("_", " "),
          )
        : true;
    results.push({
      file: fixture.file,
      expected: fixture.expected,
      actual,
      passed: actual === fixture.expected && keywordMatched,
      issues: validation.issues,
    });
  }
  return results;
}

async function schemaRevision(packageRoot: string): Promise<string> {
  const manifest = JSON.parse(
    await readFile(join(packageRoot, "VERSION.json"), "utf8"),
  ) as { schemaRevision?: unknown };
  return typeof manifest.schemaRevision === "string"
    ? manifest.schemaRevision
    : "missing";
}

