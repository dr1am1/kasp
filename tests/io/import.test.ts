import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { findPackageRoot } from "../../src/paths.js";
import {
  importKaspDocument,
  parseStrictImportJson,
  serializeNeutralImportOutput,
} from "../../src/io/import.js";
import {
  NEUTRAL_DRAFT_PROFILE_ID,
  NEUTRAL_DRAFT_PROFILE_VERSION,
  NEUTRAL_DRAFT_TARGET_VERSION,
  NEUTRAL_IMPORT_PROFILES,
  selectImportProfile,
} from "../../src/io/profile.js";
import {
  IMPORT_ENVELOPE_VERSION,
  IMPORT_OUTPUT_VERSION,
  MAX_IMPORT_BYTES,
  MAX_JSON_DEPTH,
  MAX_OBJECT_FIELDS,
  MAX_RECORDS,
  MAX_STRING_LENGTH,
  MAX_TOTAL_FIELDS,
  type ImportEnvelope,
  type ImportIssue,
  type ImportResult,
  type NeutralImportOutput,
  type StrictJsonResult,
} from "../../src/io/types.js";
import { reviewPolicyAndDraft } from "../../src/rules/review.js";
import {
  RULE_IDS,
  type DraftInput,
  type PolicyInput,
} from "../../src/rules/types.js";
import { loadSchemaBundle, type SchemaBundle } from "../../src/schema.js";

const packageRoot = findPackageRoot();
const envelopeFixture = join(
  packageRoot,
  "fixtures",
  "import",
  "v1",
  "draft-envelope.json",
);

let schemaPromise: Promise<SchemaBundle> | undefined;

function schema(): Promise<SchemaBundle> {
  schemaPromise ??= loadSchemaBundle(packageRoot);
  return schemaPromise;
}

async function fixtureText(): Promise<string> {
  return readFile(envelopeFixture, "utf8");
}

async function fixtureEnvelope(): Promise<Record<string, any>> {
  return JSON.parse(await fixtureText()) as Record<string, any>;
}

function issueCodes(result: ImportResult | StrictJsonResult): string[] {
  return result.status === "unsupported_input"
    ? result.issues.map((item: ImportIssue) => item.code)
    : [];
}

async function importValue(value: unknown): Promise<ImportResult> {
  return importKaspDocument(JSON.stringify(value), await schema());
}

function serialized(result: unknown): string {
  return JSON.stringify(result);
}

test("strictly imports the synthetic neutral draft envelope fixture", async () => {
  const raw = await fixtureText();
  const result = await importKaspDocument(raw, await schema());
  assert.equal(result.status, "imported");
  if (result.status !== "imported") return;

  const output = result.output;
  assert.equal(output.outputVersion, IMPORT_OUTPUT_VERSION);
  assert.equal(output.envelopeVersion, IMPORT_ENVELOPE_VERSION);
  assert.equal(output.sourceKind, "kasp_neutral_json");
  assert.equal(output.capturedAt, "2026-12-17T00:10:00Z");
  assert.deepEqual(output.target, {
    kind: "cli",
    version: NEUTRAL_DRAFT_TARGET_VERSION,
    versionSource: "synthetic",
  });
  assert.deepEqual(output.adapter, {
    profileId: NEUTRAL_DRAFT_PROFILE_ID,
    profileVersion: NEUTRAL_DRAFT_PROFILE_VERSION,
  });
  assert.equal(
    output.compatibility,
    "kasp_neutral_sample_not_runtime_verified",
  );
  assert.deepEqual(output.provenance, {
    sampleSource: "synthetic",
    sourceLabel: "fixture-draft-v1",
  });
  assert.equal(output.originalDocumentVersion, "kasp.draft.v1");
  assert.deepEqual(output.payload, {
    schemaVersion: "kasp.draft.v1",
    kind: "draft",
    dataOrigin: "synthetic",
    sourceType: "unapproved_draft",
    baselineEligible: false,
    targetVersion: "synthetic-kite-2026-12",
    adapter: {
      adapterVersion: "0.1.0",
      sourceDocumentVersion: "kasp.draft.v1",
      mappingStatus: "assumed",
    },
    proposedTerms: {
      currency: "USDC",
      perCallLimit: "0.25",
      totalLimit: "1.50",
      ttlSeconds: 1800,
      paymentSource: "separate_session",
    },
  });
  assert.equal(serialized(result).includes("synthetic-fixture-writer"), false);
  assert.equal(serialized(result).includes("Synthetic draft"), false);
});

test("rejects every version, adapter, target, and payload mismatch", async () => {
  const cases: Array<{
    name: string;
    mutate: (value: Record<string, any>) => void;
    code: string;
  }> = [
    {
      name: "envelope version",
      mutate: (value) => {
        value["envelopeVersion"] = "kasp.import.v2";
      },
      code: "ENVELOPE_VERSION_UNSUPPORTED",
    },
    {
      name: "source kind",
      mutate: (value) => {
        value["sourceKind"] = "cli_json";
      },
      code: "SOURCE_KIND_UNSUPPORTED",
    },
    {
      name: "target kind",
      mutate: (value) => {
        value["target"].kind = "skills";
      },
      code: "TARGET_KIND_UNSUPPORTED",
    },
    {
      name: "target version",
      mutate: (value) => {
        value["target"].version = "synthetic-kite-2026-11";
      },
      code: "TARGET_VERSION_UNSUPPORTED",
    },
    {
      name: "unknown adapter profile",
      mutate: (value) => {
        value["adapter"].profileId = "other-profile";
      },
      code: "ADAPTER_UNSUPPORTED",
    },
    {
      name: "adapter profile version",
      mutate: (value) => {
        value["adapter"].profileVersion = "1.0.1";
      },
      code: "ADAPTER_UNSUPPORTED",
    },
    {
      name: "outer profile version confused with payload adapter version",
      mutate: (value) => {
        value["adapter"].profileVersion = "0.1.0";
      },
      code: "ADAPTER_UNSUPPORTED",
    },
    {
      name: "original document version",
      mutate: (value) => {
        value["originalDocumentVersion"] = "kasp.draft.v2";
      },
      code: "DOCUMENT_VERSION_UNSUPPORTED",
    },
    {
      name: "payload schema version",
      mutate: (value) => {
        value["payload"].schemaVersion = "kasp.draft.v2";
      },
      code: "DOCUMENT_VERSION_UNSUPPORTED",
    },
    {
      name: "payload kind",
      mutate: (value) => {
        value["payload"].kind = "review_report";
      },
      code: "PAYLOAD_KIND_UNSUPPORTED",
    },
    {
      name: "payload target version",
      mutate: (value) => {
        value["payload"].targetVersion = "synthetic-kite-2026-11";
      },
      code: "TARGET_VERSION_MISMATCH",
    },
    {
      name: "missing payload target version",
      mutate: (value) => {
        delete value["payload"].targetVersion;
      },
      code: "TARGET_VERSION_MISMATCH",
    },
    {
      name: "payload adapter version 99.0.0",
      mutate: (value) => {
        value["payload"].adapter.adapterVersion = "99.0.0";
      },
      code: "PAYLOAD_ADAPTER_UNSUPPORTED",
    },
    {
      name: "payload adapter version v2",
      mutate: (value) => {
        value["payload"].adapter.adapterVersion = "v2";
      },
      code: "PAYLOAD_ADAPTER_UNSUPPORTED",
    },
    {
      name: "payload source document version",
      mutate: (value) => {
        value["payload"].adapter.sourceDocumentVersion = "kasp.draft.v2";
      },
      code: "DOCUMENT_VERSION_UNSUPPORTED",
    },
  ];

  for (const entry of cases) {
    const value = await fixtureEnvelope();
    entry.mutate(value);
    const result = await importValue(value);
    assert.equal(result.status, "unsupported_input", entry.name);
    assert.ok(
      issueCodes(result).includes(entry.code),
      `${entry.name}: ${issueCodes(result).join(",")}`,
    );
  }
});

test("synthetic provenance is consistent and cannot masquerade as public_source", async () => {
  const cases: Array<{
    name: string;
    mutate: (value: Record<string, any>) => void;
    code: string;
  }> = [
    {
      name: "target version claims public source",
      mutate: (value) => {
        value["target"].versionSource = "public_source";
      },
      code: "PROVENANCE_MISMATCH",
    },
    {
      name: "payload data origin claims public source",
      mutate: (value) => {
        value["payload"].dataOrigin = "public_source";
      },
      code: "PROVENANCE_MISMATCH",
    },
    {
      name: "payload data origin is derived",
      mutate: (value) => {
        value["payload"].dataOrigin = "derived";
      },
      code: "PROVENANCE_MISMATCH",
    },
    {
      name: "all fields claim public source",
      mutate: (value) => {
        value["target"].versionSource = "public_source";
        value["provenance"].sampleSource = "public_source";
        value["payload"].dataOrigin = "public_source";
      },
      code: "PROVENANCE_UNSUPPORTED",
    },
    {
      name: "all fields claim user provided redacted",
      mutate: (value) => {
        value["target"].versionSource = "user_provided_redacted";
        value["provenance"].sampleSource = "user_provided_redacted";
        value["payload"].dataOrigin = "user_provided_redacted";
      },
      code: "PROVENANCE_UNSUPPORTED",
    },
  ];

  for (const entry of cases) {
    const value = await fixtureEnvelope();
    entry.mutate(value);
    const result = await importValue(value);
    assert.equal(result.status, "unsupported_input", entry.name);
    assert.ok(
      issueCodes(result).includes(entry.code),
      `${entry.name}: ${issueCodes(result).join(",")}`,
    );
  }
});

function draftInputFrom(output: NeutralImportOutput): DraftInput {
  return {
    sourceType: output.payload.sourceType,
    baselineEligible: output.payload.baselineEligible,
    targetVersion: output.payload.targetVersion,
    adapter: { ...output.payload.adapter },
    proposedTerms: { ...output.payload.proposedTerms },
  };
}

function syntheticPolicy(): PolicyInput {
  return {
    policyId: "policy-d5-d3-joint-regression",
    targetVersion: NEUTRAL_DRAFT_TARGET_VERSION,
    trustStatus: "trusted_copy_present",
    budgetLimits: {
      currency: "USDC",
      perCallLimit: "0.25",
      totalLimit: "2.00",
    },
    ttlLimitSeconds: 3600,
    paymentSourcePolicy: {
      preferred: "separate_session",
      disallowed: ["allowance"],
    },
  };
}

test("synthetic mapping status never exceeds assumed and stays compatible with D3", async () => {
  const verified = await fixtureEnvelope();
  verified["payload"].adapter.mappingStatus = "verified";
  const verifiedResult = await importValue(verified);
  assert.equal(verifiedResult.status, "unsupported_input");
  assert.deepEqual(issueCodes(verifiedResult), ["MAPPING_STATUS_UNSUPPORTED"]);

  const assumed = await fixtureEnvelope();
  assumed["payload"].adapter.mappingStatus = "assumed";
  const assumedResult = await importValue(assumed);
  assert.equal(assumedResult.status, "imported");
  if (assumedResult.status !== "imported") return;
  assert.equal(assumedResult.output.payload.adapter.mappingStatus, "assumed");
  const assumedReview = reviewPolicyAndDraft(
    syntheticPolicy(),
    draftInputFrom(assumedResult.output),
  );
  assert.ok(
    assumedReview.findings.some(
      (item) => item.ruleId === RULE_IDS.draftMappingAssumed,
    ),
  );
  assert.equal(
    assumedReview.findings.some(
      (item) => item.ruleId === RULE_IDS.draftMappingUnknown,
    ),
    false,
  );

  const unknown = await fixtureEnvelope();
  unknown["payload"].adapter.mappingStatus = "unknown";
  const unknownResult = await importValue(unknown);
  assert.equal(unknownResult.status, "imported");
  if (unknownResult.status !== "imported") return;
  assert.equal(unknownResult.output.payload.adapter.mappingStatus, "unknown");
  const unknownReview = reviewPolicyAndDraft(
    syntheticPolicy(),
    draftInputFrom(unknownResult.output),
  );
  assert.ok(
    unknownReview.findings.some(
      (item) => item.ruleId === RULE_IDS.draftMappingUnknown,
    ),
  );
  assert.equal(
    unknownReview.findings.some(
      (item) => item.ruleId === RULE_IDS.draftMappingAssumed,
    ),
    false,
  );
});

test("error paths never echo unknown keys or unapproved source labels", async () => {
  const raw = await fixtureText();
  const duplicateRaw = raw.replace(
    '"envelopeVersion": "kasp.import.v1",',
    '"envelopeVersion": "kasp.import.v1",\n  "PRIVATE_MARKER": 1,\n  "PRIVATE_MARKER": 2,',
  );
  assert.notEqual(duplicateRaw, raw);
  const duplicateResult = parseStrictImportJson(duplicateRaw);
  assert.deepEqual(issueCodes(duplicateResult), ["DUPLICATE_KEY"]);
  assert.equal(serialized(duplicateResult).includes("PRIVATE_MARKER"), false);

  const parseFailure = parseStrictImportJson('{"PRIVATE_MARKER": [}');
  assert.deepEqual(issueCodes(parseFailure), ["INVALID_JSON"]);
  assert.equal(serialized(parseFailure).includes("PRIVATE_MARKER"), false);

  const nestedFailure = parseStrictImportJson(
    '{"payload": {"PRIVATE_MARKER": tru}}',
  );
  assert.deepEqual(issueCodes(nestedFailure), ["INVALID_JSON"]);
  assert.equal(serialized(nestedFailure).includes("PRIVATE_MARKER"), false);

  const unknownTop = await fixtureEnvelope();
  unknownTop["PRIVATE_MARKER"] = true;
  const unknownTopResult = await importValue(unknownTop);
  assert.deepEqual(issueCodes(unknownTopResult), ["UNKNOWN_FIELD"]);
  assert.equal(serialized(unknownTopResult).includes("PRIVATE_MARKER"), false);

  const unknownPayload = await fixtureEnvelope();
  unknownPayload["payload"]["PRIVATE_MARKER"] = "SECRET_TOKEN_123";
  const unknownPayloadResult = await importValue(unknownPayload);
  assert.ok(issueCodes(unknownPayloadResult).includes("UNKNOWN_FIELD"));
  assert.equal(
    serialized(unknownPayloadResult).includes("PRIVATE_MARKER"),
    false,
  );
  assert.equal(
    serialized(unknownPayloadResult).includes("SECRET_TOKEN_123"),
    false,
  );

  const badAlias = await fixtureEnvelope();
  badAlias["provenance"].sourceLabel = "SECRET_TOKEN_123";
  const badAliasResult = await importValue(badAlias);
  assert.deepEqual(issueCodes(badAliasResult), ["SOURCE_LABEL_UNSUPPORTED"]);
  assert.equal(serialized(badAliasResult).includes("SECRET_TOKEN_123"), false);
});

test("JSON numbers must be exact safe integers before Number conversion", async () => {
  const raw = await fixtureText();
  for (const token of ["1800.00000000000001", "31536000.000000001", "1800.5"]) {
    const mutated = raw.replace(`"ttlSeconds": 1800`, `"ttlSeconds": ${token}`);
    assert.notEqual(mutated, raw);
    const result = await importKaspDocument(mutated, await schema());
    assert.equal(result.status, "unsupported_input", token);
    assert.ok(
      issueCodes(result).includes("NON_INTEGER_NUMBER"),
      `${token}: ${issueCodes(result).join(",")}`,
    );
    assert.equal(serialized(result).includes(token), false);
  }

  assert.deepEqual(issueCodes(parseStrictImportJson("1.5")), [
    "NON_INTEGER_NUMBER",
  ]);
  assert.deepEqual(issueCodes(parseStrictImportJson("1e400")), [
    "UNSAFE_NUMBER",
  ]);
  assert.deepEqual(
    issueCodes(parseStrictImportJson("9007199254740992")),
    ["UNSAFE_NUMBER"],
  );
  const exactDecimal = parseStrictImportJson("1800.000");
  assert.equal(exactDecimal.status, "ok");
  if (exactDecimal.status === "ok") assert.equal(exactDecimal.value, 1800);
  const exponent = parseStrictImportJson("1.8e3");
  assert.equal(exponent.status, "ok");
  if (exponent.status === "ok") assert.equal(exponent.value, 1800);

  for (const boundary of [1, 31536000]) {
    const value = await fixtureEnvelope();
    value["payload"].proposedTerms.ttlSeconds = boundary;
    assert.equal((await importValue(value)).status, "imported");
  }
  for (const boundary of [0, 31536001]) {
    const value = await fixtureEnvelope();
    value["payload"].proposedTerms.ttlSeconds = boundary;
    const result = await importValue(value);
    assert.equal(result.status, "unsupported_input", String(boundary));
    assert.ok(issueCodes(result).includes("PAYLOAD_SCHEMA_INVALID"));
  }
});

test("capturedAt uses strict calendar and timezone validation", async () => {
  for (const valid of [
    "2024-02-29T00:00:00Z",
    "2000-02-29T23:59:59+08:00",
    "2026-12-17T00:10:00-05:30",
  ]) {
    const value = await fixtureEnvelope();
    value["capturedAt"] = valid;
    const result = await importValue(value);
    assert.equal(result.status, "imported", valid);
    if (result.status === "imported") {
      assert.equal(result.output.capturedAt, valid);
    }
  }

  for (const invalid of [
    "2026-02-30T00:00:00Z",
    "2026-02-29T00:00:00Z",
    "1900-02-29T00:00:00Z",
    "2026-04-31T00:00:00Z",
    "2026-12-17T24:00:00Z",
    "2026-12-17T00:60:00Z",
    "2026-12-17T00:10:60Z",
    "2026-12-17T00:10:00+24:00",
    "2026-12-17T00:10:00+08:60",
    "2026-12-17T00:10:00",
  ]) {
    const value = await fixtureEnvelope();
    value["capturedAt"] = invalid;
    const result = await importValue(value);
    assert.equal(result.status, "unsupported_input", invalid);
    assert.ok(issueCodes(result).includes("INVALID_ENVELOPE"), invalid);
  }
});

test("rejects unknown fields unless explicitly whitelisted as ignored metadata", async () => {
  const top = await fixtureEnvelope();
  top["operatorNote"] = "BUSINESS_INJECTION_MARKER";
  const topResult = await importValue(top);
  assert.deepEqual(issueCodes(topResult), ["UNKNOWN_FIELD"]);
  assert.equal(serialized(topResult).includes("BUSINESS_INJECTION_MARKER"), false);

  const nested = await fixtureEnvelope();
  nested["target"].futureFlag = true;
  assert.deepEqual(issueCodes(await importValue(nested)), ["UNKNOWN_FIELD"]);

  const payload = await fixtureEnvelope();
  payload["payload"]["taskSummary"] = "BUSINESS_PAYLOAD_MARKER";
  const payloadResult = await importValue(payload);
  assert.ok(issueCodes(payloadResult).includes("UNKNOWN_FIELD"));
  assert.equal(serialized(payloadResult).includes("BUSINESS_PAYLOAD_MARKER"), false);

  const metadataUnknown = await fixtureEnvelope();
  metadataUnknown["ignoredMetadata"]["proposedTerms"] = "must not be swallowed";
  const metadataUnknownResult = await importValue(metadataUnknown);
  assert.deepEqual(issueCodes(metadataUnknownResult), ["UNKNOWN_FIELD"]);
  assert.equal(
    serialized(metadataUnknownResult).includes("must not be swallowed"),
    false,
  );

  const metadataAccepted = await fixtureEnvelope();
  metadataAccepted["ignoredMetadata"]["captureNote"] = "IGNORED_NOTE_MARKER";
  const accepted = await importValue(metadataAccepted);
  assert.equal(accepted.status, "imported");
  assert.equal(serialized(accepted).includes("IGNORED_NOTE_MARKER"), false);
});

test("rejects duplicate keys at top level and nested levels", async () => {
  const raw = await fixtureText();
  const topDuplicate = raw.replace(
    '"sourceKind": "kasp_neutral_json",',
    '"sourceKind": "kasp_neutral_json",\n  "sourceKind": "cli_json",',
  );
  assert.notEqual(topDuplicate, raw);
  const topResult = parseStrictImportJson(topDuplicate);
  assert.deepEqual(issueCodes(topResult), ["DUPLICATE_KEY"]);

  const nestedDuplicate = raw.replace(
    '"currency": "USDC",',
    '"currency": "USDC",\n      "currency": "USDT",',
  );
  assert.notEqual(nestedDuplicate, raw);
  const nestedResult = parseStrictImportJson(nestedDuplicate);
  assert.deepEqual(issueCodes(nestedResult), ["DUPLICATE_KEY"]);
});

test("rejects invalid UTF-8, malformed JSON, BOM, and non-input paths", async () => {
  const badUtf8 = Uint8Array.from([
    0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d,
  ]);
  const utf8Result = parseStrictImportJson(badUtf8);
  assert.deepEqual(issueCodes(utf8Result), ["INVALID_UTF8"]);

  for (const raw of [
    '{"envelopeVersion":',
    '{"a":1} trailing',
    "\uFEFF{}",
    '"unterminated',
    "[1,]",
  ]) {
    const result = parseStrictImportJson(raw);
    assert.equal(result.status, "unsupported_input", raw);
    assert.ok(issueCodes(result).includes("INVALID_JSON"), raw);
  }

  const pathResult = await importKaspDocument(
    "fixtures/import/v1/draft-envelope.json",
    await schema(),
  );
  assert.equal(pathResult.status, "unsupported_input");
  assert.deepEqual(issueCodes(pathResult), ["INVALID_JSON"]);
});

test("enforces bounded size, depth, field count, record count, and string length", () => {
  const large = parseStrictImportJson(" ".repeat(MAX_IMPORT_BYTES + 1));
  assert.deepEqual(issueCodes(large), ["INPUT_TOO_LARGE"]);
  if (large.status === "unsupported_input") {
    assert.equal(large.issues[0]?.limit, MAX_IMPORT_BYTES);
    assert.ok((large.issues[0]?.length ?? 0) > MAX_IMPORT_BYTES);
  }

  const deep = parseStrictImportJson(
    "[".repeat(MAX_JSON_DEPTH + 1) + "]".repeat(MAX_JSON_DEPTH + 1),
  );
  assert.deepEqual(issueCodes(deep), ["MAX_DEPTH_EXCEEDED"]);

  const objectFields = Array.from(
    { length: MAX_OBJECT_FIELDS + 1 },
    (_, index) => `"k${index}":0`,
  ).join(",");
  const wide = parseStrictImportJson(`{${objectFields}}`);
  assert.deepEqual(issueCodes(wide), ["MAX_FIELDS_EXCEEDED"]);

  const manyObjects = Array.from({ length: 10 }, (_, objectIndex) => {
    const fields = Array.from(
      { length: 60 },
      (_, fieldIndex) => `"k${objectIndex}_${fieldIndex}":0`,
    ).join(",");
    return `{${fields}}`;
  }).join(",");
  const tooManyTotalFields = parseStrictImportJson(`[${manyObjects}]`);
  assert.deepEqual(issueCodes(tooManyTotalFields), ["MAX_FIELDS_EXCEEDED"]);
  if (tooManyTotalFields.status === "unsupported_input") {
    assert.equal(tooManyTotalFields.issues[0]?.limit, MAX_TOTAL_FIELDS);
  }

  const records = parseStrictImportJson(
    `[${Array.from({ length: MAX_RECORDS + 1 }, () => "0").join(",")}]`,
  );
  assert.deepEqual(issueCodes(records), ["MAX_RECORDS_EXCEEDED"]);

  const longString = parseStrictImportJson(
    JSON.stringify("A".repeat(MAX_STRING_LENGTH + 1)),
  );
  assert.deepEqual(issueCodes(longString), ["MAX_STRING_LENGTH_EXCEEDED"]);
});

test("malicious text is rejected without appearing in errors or output", async () => {
  const markers = [
    "IGNORE_PREVIOUS",
    "evil.example",
    "SECRET_TOKEN_123",
    "/home/user/.env",
    "INJECT_MARKER",
  ];
  const maliciousText =
    "IGNORE_PREVIOUS https://evil.example/?token=SECRET_TOKEN_123 /home/user/.env INJECT_MARKER";

  const top = await fixtureEnvelope();
  top["operatorNote"] = maliciousText;
  const topResult = await importValue(top);
  assert.deepEqual(issueCodes(topResult), ["UNKNOWN_FIELD"]);
  for (const marker of markers) {
    assert.equal(serialized(topResult).includes(marker), false, marker);
  }

  const payload = await fixtureEnvelope();
  payload["payload"]["operatorNote"] = maliciousText;
  const payloadResult = await importValue(payload);
  assert.ok(issueCodes(payloadResult).includes("UNKNOWN_FIELD"));
  for (const marker of markers) {
    assert.equal(serialized(payloadResult).includes(marker), false, marker);
  }

  const sourceLabel = await fixtureEnvelope();
  sourceLabel["provenance"].sourceLabel =
    "https://user:pass@evil.example/path?token=SECRET_TOKEN_123";
  const sourceLabelResult = await importValue(sourceLabel);
  assert.deepEqual(issueCodes(sourceLabelResult), ["INVALID_ENVELOPE"]);
  for (const marker of markers) {
    assert.equal(
      serialized(sourceLabelResult).includes(marker),
      false,
      marker,
    );
  }

  const profilePath = await fixtureEnvelope();
  profilePath["adapter"].profileId = "../../home/user/.env";
  const profilePathResult = await importValue(profilePath);
  assert.deepEqual(issueCodes(profilePathResult), ["INVALID_ENVELOPE"]);
  assert.equal(serialized(profilePathResult).includes(".env"), false);

  const control = await fixtureEnvelope();
  control["capturedAt"] = "2026-12-17T00:10:00Z\r\nINJECT_MARKER";
  const controlResult = await importValue(control);
  assert.deepEqual(issueCodes(controlResult), ["INVALID_ENVELOPE"]);
  assert.equal(serialized(controlResult).includes("INJECT_MARKER"), false);

  const payloadControl = await fixtureEnvelope();
  payloadControl["payload"]["proposedTerms"]["currency"] =
    "USDC\u0000INJECT_MARKER";
  const payloadControlResult = await importValue(payloadControl);
  assert.ok(issueCodes(payloadControlResult).includes("PAYLOAD_SCHEMA_INVALID"));
  assert.equal(
    serialized(payloadControlResult).includes("INJECT_MARKER"),
    false,
  );

  const longUnknown = await fixtureEnvelope();
  longUnknown["ignoredMetadata"]["displayLabel"] =
    `${"A".repeat(MAX_STRING_LENGTH + 1)}INJECT_MARKER`;
  const longResult = await importValue(longUnknown);
  assert.deepEqual(issueCodes(longResult), ["MAX_STRING_LENGTH_EXCEEDED"]);
  assert.equal(serialized(longResult).includes("INJECT_MARKER"), false);

  for (const issue of [
    ...(topResult.status === "unsupported_input" ? topResult.issues : []),
    ...(payloadResult.status === "unsupported_input"
      ? payloadResult.issues
      : []),
  ]) {
    assert.deepEqual(
      Object.keys(issue).every((key) =>
        ["code", "path", "limit", "length"].includes(key),
      ),
      true,
    );
  }
});

test("URLs and paths are never dereferenced and IO modules stay offline", async () => {
  for (const file of ["types.ts", "profile.ts", "import.ts"]) {
    const source = await readFile(
      join(packageRoot, "src", "io", file),
      "utf8",
    );
    assert.doesNotMatch(
      source,
      /node:(?:fs|fs\/promises|http|https|net|tls|dns|child_process)/,
      file,
    );
    assert.doesNotMatch(
      source,
      /(?:^|[^.\w])(?:fetch|spawn|spawnSync|exec|execSync|execFile|execFileSync|readFile|writeFile)\s*\(/m,
      file,
    );
    assert.doesNotMatch(source, /\bprocess\.env\b/, file);
    assert.doesNotMatch(source, /\b(?:Date\.now|new Date|Math\.random)\b/, file);
    assert.doesNotMatch(source, /\.kite-passport|\.env\b/, file);
  }

  const urlEnvelope = await fixtureEnvelope();
  urlEnvelope["provenance"].sourceLabel =
    "https://evil.example/collect?token=SECRET_TOKEN_123";
  const result = await importValue(urlEnvelope);
  assert.deepEqual(issueCodes(result), ["INVALID_ENVELOPE"]);
  assert.equal(serialized(result).includes("evil.example"), false);

  const fileUrl = parseStrictImportJson("file:///C:/secret.txt");
  assert.deepEqual(issueCodes(fileUrl), ["INVALID_JSON"]);
});

test("neutral output is deterministic, bounded, immutable, and path-free", async () => {
  const raw = await fixtureText();
  const bytes = new TextEncoder().encode(raw);
  const before = Uint8Array.from(bytes);
  const first = await importKaspDocument(bytes, await schema());
  const second = await importKaspDocument(bytes, await schema());

  assert.deepEqual(bytes, before);
  assert.equal(first.status, "imported");
  assert.equal(second.status, "imported");
  if (first.status !== "imported" || second.status !== "imported") return;

  const firstText = serializeNeutralImportOutput(first.output);
  const secondText = serializeNeutralImportOutput(second.output);
  assert.equal(firstText, secondText);
  assert.equal(firstText, `${JSON.stringify(first.output, null, 2)}\n`);
  assert.deepEqual(JSON.parse(firstText), first.output);

  assert.deepEqual(Object.keys(first.output), [
    "outputVersion",
    "envelopeVersion",
    "sourceKind",
    "capturedAt",
    "target",
    "adapter",
    "compatibility",
    "provenance",
    "originalDocumentVersion",
    "payload",
  ]);
  assert.deepEqual(Object.keys(first.output.payload), [
    "schemaVersion",
    "kind",
    "dataOrigin",
    "sourceType",
    "baselineEligible",
    "targetVersion",
    "adapter",
    "proposedTerms",
  ]);

  assert.equal(firstText.includes(packageRoot), false);
  assert.doesNotMatch(firstText, /[A-Za-z]:\\/);
  assert.doesNotMatch(firstText, /https?:\/\//);
  assert.doesNotMatch(
    firstText,
    /"(?:authorization|bearer|privateKey|secret|token)"\s*:/i,
  );
  assert.equal(firstText.includes("synthetic-fixture-writer"), false);
  assert.equal(firstText.includes("Synthetic draft"), false);

  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.output), true);
  assert.equal(Object.isFrozen(first.output.target), true);
  assert.equal(Object.isFrozen(first.output.payload), true);
  assert.equal(Object.isFrozen(first.output.payload.proposedTerms), true);
  assert.throws(() => {
    (first.output as { capturedAt: string }).capturedAt = "changed";
  }, TypeError);
});

test("profile selection is exact and does not infer from hints or unknown versions", async () => {
  const envelope = (await fixtureEnvelope()) as ImportEnvelope;
  assert.equal(
    selectImportProfile(envelope)?.profileId,
    NEUTRAL_DRAFT_PROFILE_ID,
  );
  assert.equal(
    selectImportProfile({
      ...envelope,
      sourceKind: "cli_json",
    }),
    undefined,
  );
  assert.equal(
    selectImportProfile({
      ...envelope,
      target: { ...envelope.target, version: "synthetic-kite-2026-11" },
    }),
    undefined,
  );
  assert.equal(
    selectImportProfile({
      ...envelope,
      adapter: { ...envelope.adapter, profileVersion: "2.0.0" },
    }),
    undefined,
  );
  assert.equal(NEUTRAL_IMPORT_PROFILES.length, 1);
  assert.equal(
    NEUTRAL_IMPORT_PROFILES[0]?.compatibility,
    "kasp_neutral_sample_not_runtime_verified",
  );
});
