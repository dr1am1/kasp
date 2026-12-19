import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { loadSchemaBundle, readSchemaVersion } from "../src/schema.js";
import { findPackageRoot } from "../src/paths.js";
import { assertBudgetLimits, MoneyError } from "../src/money.js";
import { assertFixtureMoney } from "../src/fixtures.js";

const packageRoot = findPackageRoot();

async function fixture(path: string): Promise<unknown> {
  return JSON.parse(
    await readFile(join(packageRoot, "fixtures", "v1", path), "utf8"),
  ) as unknown;
}

test("schema bundle compiles under strict Ajv 2020-12 settings", async () => {
  const schema = await loadSchemaBundle(packageRoot);
  const result = schema.validate(await fixture("valid/policy-trusted.json"));
  assert.equal(result.valid, true);
  assert.deepEqual(result.issues, []);
});

test("schema rejects unknown versions and unknown properties", async () => {
  const schema = await loadSchemaBundle(packageRoot);
  const value = (await fixture("valid/policy-trusted.json")) as Record<
    string,
    unknown
  >;

  const versionResult = schema.validate({ ...value, schemaVersion: "kasp.policy.v2" });
  assert.equal(versionResult.valid, false);
  assert.ok(versionResult.issues.some((issue) => issue.path === "/schemaVersion"));

  const fieldResult = schema.validate({ ...value, futureField: true });
  assert.equal(fieldResult.valid, false);
  assert.ok(fieldResult.issues.some((issue) => issue.keyword === "additionalProperties"));
});

test("trusted-copy claims require a digest and timestamp", async () => {
  const schema = await loadSchemaBundle(packageRoot);
  const value = (await fixture("valid/policy-trusted.json")) as Record<
    string,
    unknown
  >;
  const trust = value["trust"] as Record<string, unknown>;
  const digestless = schema.validate({
    ...value,
    trust: {
      source: trust["source"],
      userConfirmed: trust["userConfirmed"],
      trustedCopyStatus: "present",
    },
  });
  assert.equal(digestless.valid, false);
  assert.ok(
    digestless.issues.some(
      (issue) =>
        issue.path === "/trust" &&
        issue.keyword === "required" &&
        issue.message.includes("trustedCopySha256"),
    ),
  );
});

test("zero routing cost cannot carry a hidden amount", async () => {
  const schema = await loadSchemaBundle(packageRoot);
  const value = schema.validate(await fixture("invalid/quote-zero-with-amount.json"));
  assert.equal(value.valid, false);
  assert.ok(
    value.issues.some(
      (issue) => issue.path === "/routingCost" || issue.path === "/routingCost/amount",
    ),
  );
});

test("schema accepts parseable limits but exact money validation rejects per-call above total", async () => {
  const schema = await loadSchemaBundle(packageRoot);
  const value = (await fixture("valid/policy-trusted.json")) as Record<
    string,
    unknown
  >;
  const limits = value["budgetLimits"] as Record<string, unknown>;
  const result = schema.validate({
    ...value,
    budgetLimits: {
      ...limits,
      perCallLimit: "1.00",
      totalLimit: "0.50",
    },
  });
  assert.equal(result.valid, true);
  assert.throws(
    () =>
      assertBudgetLimits({
        currency: "USDC",
        perCallLimit: "1.00",
        totalLimit: "0.50",
      }),
    (error: unknown) =>
      error instanceof MoneyError && error.code === "BUDGET_ORDER_INVALID",
  );
});

test("schemaVersion reader accepts only a string field", () => {
  assert.equal(readSchemaVersion({ schemaVersion: "kasp.policy.v1" }), "kasp.policy.v1");
  assert.equal(readSchemaVersion({ schemaVersion: 1 }), undefined);
  assert.equal(readSchemaVersion([]), undefined);
  assert.equal(readSchemaVersion(null), undefined);
});

test("invalid fixture expectations match concrete schema keywords", async () => {
  const schema = await loadSchemaBundle(packageRoot);
  const manifest = JSON.parse(
    await readFile(join(packageRoot, "fixtures", "v1", "manifest.json"), "utf8"),
  ) as {
    fixtures: Array<{
      file: string;
      expected: "valid" | "invalid";
      expectedIssueKeyword?: string;
    }>;
  };
  assert.ok(manifest.fixtures.length > 0);

  for (const entry of manifest.fixtures) {
    const result = schema.validate(await fixture(entry.file));
    let moneyValid = true;
    if (result.valid) {
      try {
        assertFixtureMoney(await fixture(entry.file));
      } catch (error) {
        assert.ok(error instanceof MoneyError, entry.file);
        moneyValid = false;
      }
    }
    assert.equal(
      result.valid && moneyValid,
      entry.expected === "valid",
      entry.file,
    );
    if (entry.expectedIssueKeyword !== undefined) {
      const keyword = entry.expectedIssueKeyword.replaceAll("_", " ");
      assert.ok(
        result.issues.some((issue) => issue.keyword === keyword),
        `${entry.file} did not produce ${entry.expectedIssueKeyword}: ${JSON.stringify(result.issues)}`,
      );
    }
  }
});

