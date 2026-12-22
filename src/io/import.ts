import type { KaspDocument, SchemaBundle, SchemaIssue } from "../schema.js";
import {
  NEUTRAL_IMPORT_PROFILES,
  selectImportProfile,
} from "./profile.js";
import {
  IGNORED_METADATA_KEYS,
  IMPORT_ENVELOPE_VERSION,
  IMPORT_OUTPUT_VERSION,
  IMPORT_SAMPLE_SOURCES,
  IMPORT_SOURCE_KINDS,
  IMPORT_TARGET_KINDS,
  MAX_IMPORT_BYTES,
  MAX_JSON_DEPTH,
  MAX_OBJECT_FIELDS,
  MAX_RECORDS,
  MAX_STRING_LENGTH,
  MAX_TOTAL_FIELDS,
  type IgnoredMetadataKey,
  type ImportEnvelope,
  type ImportIssue,
  type ImportProfile,
  type ImportResult,
  type ImportSampleSource,
  type ImportSourceKind,
  type ImportTargetKind,
  type NeutralImportOutput,
  type StrictJsonResult,
} from "./types.js";

const MAX_NUMBER_LENGTH = 128;
const MAX_ISSUES = 32;
const MAX_METADATA_VALUE_LENGTH = 256;

const SAFE_LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const VERSION_STRING = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const DOCUMENT_VERSION = /^kasp\.[a-z_]+\.[a-z0-9]+$/;
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const JSON_NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const KNOWN_FIELD_NAMES = new Set([
  "adapter",
  "adapterVersion",
  "amount",
  "approvedAt",
  "artifactSha256",
  "asset",
  "assetId",
  "attestation",
  "baselineEligible",
  "baselineType",
  "budgetComparison",
  "budgetLimits",
  "captureNote",
  "captureTool",
  "capturedAt",
  "chain",
  "claimedBy",
  "conclusion",
  "constraintClass",
  "constraintId",
  "constraints",
  "contentParsed",
  "coverage",
  "currency",
  "dataOrigin",
  "decimals",
  "declaredScope",
  "disallowed",
  "displayLabel",
  "effectiveFrom",
  "envelopeVersion",
  "evidencePath",
  "evidenceSource",
  "expectedSource",
  "expiresAt",
  "exportedAt",
  "findings",
  "generatedAt",
  "hasNextPage",
  "ignoredMetadata",
  "kind",
  "limitations",
  "mappingStatus",
  "message",
  "nextCursor",
  "note",
  "observedAt",
  "occurredAt",
  "originalDocumentVersion",
  "outcome",
  "pageNumber",
  "pagesProvided",
  "paymentSource",
  "paymentSourcePolicy",
  "payload",
  "perCallLimit",
  "policyAssessment",
  "policyId",
  "preferred",
  "price",
  "profileId",
  "profileVersion",
  "projectVersion",
  "proposedTerms",
  "provider",
  "providerCoverageClaim",
  "provenance",
  "quoteId",
  "recordId",
  "records",
  "recordsExamined",
  "recordsOnPage",
  "redaction",
  "routingCost",
  "ruleId",
  "sampleSource",
  "schemaVersion",
  "scope",
  "serviceId",
  "sessionId",
  "severity",
  "source",
  "sourceDocumentVersion",
  "sourceId",
  "sourceKind",
  "sourceLabel",
  "sourceType",
  "status",
  "symbol",
  "target",
  "targetVersion",
  "terms",
  "totalLimit",
  "totalRecords",
  "transcribedAt",
  "truncated",
  "trust",
  "trustStatus",
  "trustedCopyObservedAt",
  "trustedCopySha256",
  "trustedCopyStatus",
  "ttlLimitSeconds",
  "ttlSeconds",
  "userConfirmed",
  "version",
  "versionSource",
  "atomicAmount",
  "actualSource",
]);

class ImportParseFailure extends Error {
  readonly issue: ImportIssue;

  constructor(issue: ImportIssue) {
    super(issue.code);
    this.name = "ImportParseFailure";
    this.issue = issue;
  }
}

function makeIssue(
  code: ImportIssue["code"],
  path: string,
  extras: { readonly limit?: number; readonly length?: number } = {},
): ImportIssue {
  return Object.freeze({
    code,
    path: path.slice(0, 256),
    ...(extras.limit === undefined ? {} : { limit: extras.limit }),
    ...(extras.length === undefined ? {} : { length: extras.length }),
  });
}

function fail(
  code: ImportIssue["code"],
  path: string,
  extras: { readonly limit?: number; readonly length?: number } = {},
): never {
  throw new ImportParseFailure(makeIssue(code, path, extras));
}

function safePointer(path: string, key: string | number): string {
  const segment =
    typeof key === "number"
      ? String(key)
      : KNOWN_FIELD_NAMES.has(key)
        ? key
        : "<field>";
  return `${path}/${segment}`.slice(0, 256);
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseExactSafeInteger(raw: string, path: string): number {
  const negative = raw.startsWith("-");
  const unsigned = negative ? raw.slice(1) : raw;
  const exponentIndex = unsigned.search(/[eE]/);
  const mantissa =
    exponentIndex === -1 ? unsigned : unsigned.slice(0, exponentIndex);
  const exponentRaw =
    exponentIndex === -1 ? "0" : unsigned.slice(exponentIndex + 1);
  let exponent: bigint;
  try {
    exponent = BigInt(exponentRaw.replace(/^\+/, ""));
  } catch {
    fail("INVALID_JSON", path);
  }
  const dotIndex = mantissa.indexOf(".");
  const integerPart = dotIndex === -1 ? mantissa : mantissa.slice(0, dotIndex);
  const fractionalPart = dotIndex === -1 ? "" : mantissa.slice(dotIndex + 1);
  let digits = `${integerPart}${fractionalPart}`.replace(/^0+/, "");
  if (digits.length === 0) {
    return 0;
  }
  const adjustment = exponent - BigInt(fractionalPart.length);
  if (adjustment < 0n) {
    const requiredZeros = -adjustment;
    if (requiredZeros > BigInt(digits.length)) {
      fail("NON_INTEGER_NUMBER", path);
    }
    const required = Number(requiredZeros);
    if (!digits.endsWith("0".repeat(required))) {
      fail("NON_INTEGER_NUMBER", path);
    }
    digits = digits.slice(0, digits.length - required);
    if (digits.length === 0) {
      digits = "0";
    }
  } else if (adjustment > 0n) {
    if (adjustment > 16n || digits.length + Number(adjustment) > 16) {
      fail("UNSAFE_NUMBER", path);
    }
    digits = `${digits}${"0".repeat(Number(adjustment))}`;
  }
  const value = BigInt(digits);
  if (value > MAX_SAFE_INTEGER_BIGINT) {
    fail("UNSAFE_NUMBER", path);
  }
  if (value === 0n) {
    return 0;
  }
  const numeric = Number(value);
  return negative ? -numeric : numeric;
}

class StrictJsonParser {
  private position = 0;
  private totalFields = 0;

  constructor(private readonly text: string) {}

  parse(): unknown {
    this.skipWhitespace();
    if (this.position >= this.text.length) {
      fail("INVALID_JSON", "/");
    }
    const value = this.parseValue("", 0);
    this.skipWhitespace();
    if (this.position !== this.text.length) {
      fail("INVALID_JSON", "/");
    }
    return value;
  }

  private skipWhitespace(): void {
    while (this.position < this.text.length) {
      const code = this.text.charCodeAt(this.position);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
        this.position += 1;
      } else {
        return;
      }
    }
  }

  private parseValue(path: string, depth: number): unknown {
    this.skipWhitespace();
    if (this.position >= this.text.length) {
      fail("INVALID_JSON", path);
    }
    const code = this.text.charCodeAt(this.position);
    if (code === 0x7b) {
      if (depth + 1 > MAX_JSON_DEPTH) {
        fail("MAX_DEPTH_EXCEEDED", path, { limit: MAX_JSON_DEPTH });
      }
      return this.parseObject(path, depth + 1);
    }
    if (code === 0x5b) {
      if (depth + 1 > MAX_JSON_DEPTH) {
        fail("MAX_DEPTH_EXCEEDED", path, { limit: MAX_JSON_DEPTH });
      }
      return this.parseArray(path, depth + 1);
    }
    if (code === 0x22) {
      return this.parseString(path);
    }
    if (code === 0x74) {
      this.expectLiteral("true", path);
      return true;
    }
    if (code === 0x66) {
      this.expectLiteral("false", path);
      return false;
    }
    if (code === 0x6e) {
      this.expectLiteral("null", path);
      return null;
    }
    if (code === 0x2d || (code >= 0x30 && code <= 0x39)) {
      return this.parseNumber(path);
    }
    return fail("INVALID_JSON", path);
  }

  private parseObject(path: string, depth: number): Record<string, unknown> {
    this.position += 1;
    this.skipWhitespace();
    const object: Record<string, unknown> = {};
    if (this.text.charCodeAt(this.position) === 0x7d) {
      this.position += 1;
      return object;
    }
    const seen = new Set<string>();
    let fieldsOnObject = 0;
    for (;;) {
      this.skipWhitespace();
      if (this.text.charCodeAt(this.position) !== 0x22) {
        fail("INVALID_JSON", path);
      }
      const key = this.parseString(path);
      const childPath = safePointer(path, key);
      fieldsOnObject += 1;
      this.totalFields += 1;
      if (fieldsOnObject > MAX_OBJECT_FIELDS) {
        fail("MAX_FIELDS_EXCEEDED", path, { limit: MAX_OBJECT_FIELDS });
      }
      if (this.totalFields > MAX_TOTAL_FIELDS) {
        fail("MAX_FIELDS_EXCEEDED", path, { limit: MAX_TOTAL_FIELDS });
      }
      if (seen.has(key)) {
        fail("DUPLICATE_KEY", childPath);
      }
      seen.add(key);
      this.skipWhitespace();
      if (this.text.charCodeAt(this.position) !== 0x3a) {
        fail("INVALID_JSON", childPath);
      }
      this.position += 1;
      const value = this.parseValue(childPath, depth);
      Object.defineProperty(object, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      this.skipWhitespace();
      const separator = this.text.charCodeAt(this.position);
      if (separator === 0x2c) {
        this.position += 1;
        continue;
      }
      if (separator === 0x7d) {
        this.position += 1;
        return object;
      }
      fail("INVALID_JSON", path);
    }
  }

  private parseArray(path: string, depth: number): unknown[] {
    this.position += 1;
    this.skipWhitespace();
    const array: unknown[] = [];
    if (this.text.charCodeAt(this.position) === 0x5d) {
      this.position += 1;
      return array;
    }
    let index = 0;
    for (;;) {
      if (index >= MAX_RECORDS) {
        fail("MAX_RECORDS_EXCEEDED", safePointer(path, index), {
          limit: MAX_RECORDS,
        });
      }
      array.push(this.parseValue(safePointer(path, index), depth));
      index += 1;
      this.skipWhitespace();
      const separator = this.text.charCodeAt(this.position);
      if (separator === 0x2c) {
        this.position += 1;
        continue;
      }
      if (separator === 0x5d) {
        this.position += 1;
        return array;
      }
      fail("INVALID_JSON", path);
    }
  }

  private parseString(path: string): string {
    this.position += 1;
    let result = "";
    for (;;) {
      if (this.position >= this.text.length) {
        fail("INVALID_JSON", path);
      }
      const code = this.text.charCodeAt(this.position);
      if (code === 0x22) {
        this.position += 1;
        return result;
      }
      if (code < 0x20 || code === 0x7f) {
        fail("CONTROL_CHARACTER", path);
      }
      if (code === 0x5c) {
        this.position += 1;
        if (this.position >= this.text.length) {
          fail("INVALID_JSON", path);
        }
        const escaped = this.text.charCodeAt(this.position);
        this.position += 1;
        switch (escaped) {
          case 0x22:
            result += '"';
            break;
          case 0x5c:
            result += "\\";
            break;
          case 0x2f:
            result += "/";
            break;
          case 0x62:
            result += "\b";
            break;
          case 0x66:
            result += "\f";
            break;
          case 0x6e:
            result += "\n";
            break;
          case 0x72:
            result += "\r";
            break;
          case 0x74:
            result += "\t";
            break;
          case 0x75: {
            const first = this.readHex4(path);
            if (first >= 0xd800 && first <= 0xdbff) {
              if (
                this.text.charCodeAt(this.position) !== 0x5c ||
                this.text.charCodeAt(this.position + 1) !== 0x75
              ) {
                fail("INVALID_UTF8", path);
              }
              this.position += 2;
              const second = this.readHex4(path);
              if (second < 0xdc00 || second > 0xdfff) {
                fail("INVALID_UTF8", path);
              }
              result += String.fromCharCode(first, second);
            } else if (first >= 0xdc00 && first <= 0xdfff) {
              fail("INVALID_UTF8", path);
            } else {
              result += String.fromCharCode(first);
            }
            break;
          }
          default:
            fail("INVALID_JSON", path);
        }
      } else if (code >= 0xd800 && code <= 0xdbff) {
        const next = this.text.charCodeAt(this.position + 1);
        if (next < 0xdc00 || next > 0xdfff) {
          fail("INVALID_UTF8", path);
        }
        result += this.text.slice(this.position, this.position + 2);
        this.position += 2;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        fail("INVALID_UTF8", path);
      } else {
        result += this.text[this.position] ?? "";
        this.position += 1;
      }
      if (result.length > MAX_STRING_LENGTH) {
        fail("MAX_STRING_LENGTH_EXCEEDED", path, { limit: MAX_STRING_LENGTH });
      }
    }
  }

  private readHex4(path: string): number {
    if (this.position + 4 > this.text.length) {
      fail("INVALID_JSON", path);
    }
    const raw = this.text.slice(this.position, this.position + 4);
    if (!/^[0-9A-Fa-f]{4}$/.test(raw)) {
      fail("INVALID_JSON", path);
    }
    this.position += 4;
    return Number.parseInt(raw, 16);
  }

  private parseNumber(path: string): number {
    JSON_NUMBER.lastIndex = this.position;
    const match = JSON_NUMBER.exec(this.text);
    if (match === null) {
      fail("INVALID_JSON", path);
    }
    const raw = match[0];
    if (raw.length > MAX_NUMBER_LENGTH) {
      fail("UNSAFE_NUMBER", path);
    }
    this.position += raw.length;
    return parseExactSafeInteger(raw, path);
  }

  private expectLiteral(literal: "true" | "false" | "null", path: string): void {
    if (!this.text.startsWith(literal, this.position)) {
      fail("INVALID_JSON", path);
    }
    this.position += literal.length;
  }
}

/**
 * Parses bounded JSON text without JSON.parse's duplicate-key tolerance.
 * It never reads files, URLs, environment state, or runs subprocesses.
 */
export function parseStrictImportJson(
  input: string | Uint8Array,
): StrictJsonResult {
  let text: string;
  if (typeof input === "string") {
    const bytes = Buffer.byteLength(input, "utf8");
    if (bytes > MAX_IMPORT_BYTES) {
      return Object.freeze({
        status: "unsupported_input" as const,
        issues: Object.freeze([
          makeIssue("INPUT_TOO_LARGE", "/", {
            length: bytes,
            limit: MAX_IMPORT_BYTES,
          }),
        ]),
      });
    }
    text = input;
  } else if (input instanceof Uint8Array) {
    if (input.byteLength > MAX_IMPORT_BYTES) {
      return Object.freeze({
        status: "unsupported_input" as const,
        issues: Object.freeze([
          makeIssue("INPUT_TOO_LARGE", "/", {
            length: input.byteLength,
            limit: MAX_IMPORT_BYTES,
          }),
        ]),
      });
    }
    try {
      text = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(input);
    } catch {
      return Object.freeze({
        status: "unsupported_input" as const,
        issues: Object.freeze([makeIssue("INVALID_UTF8", "/")]),
      });
    }
  } else {
    return Object.freeze({
      status: "unsupported_input" as const,
      issues: Object.freeze([makeIssue("INVALID_JSON", "/")]),
    });
  }

  if (text.charCodeAt(0) === 0xfeff) {
    return Object.freeze({
      status: "unsupported_input" as const,
      issues: Object.freeze([makeIssue("INVALID_JSON", "/")]),
    });
  }

  try {
    const value = new StrictJsonParser(text).parse();
    return Object.freeze({ status: "ok" as const, value });
  } catch (error) {
    if (error instanceof ImportParseFailure) {
      return Object.freeze({
        status: "unsupported_input" as const,
        issues: Object.freeze([error.issue]),
      });
    }
    return Object.freeze({
      status: "unsupported_input" as const,
      issues: Object.freeze([makeIssue("INVALID_JSON", "/")]),
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function includesValue(
  values: readonly string[],
  value: string,
): boolean {
  return values.includes(value);
}

function checkAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): ImportIssue | undefined {
  const unknown = Object.keys(record)
    .filter((key) => !allowed.includes(key))
    .sort();
  if (unknown.length > 0) {
    return makeIssue("UNKNOWN_FIELD", path);
  }
  return undefined;
}

function checkRequiredKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  path: string,
): ImportIssue | undefined {
  for (const key of required) {
    if (!hasOwn(record, key)) {
      return makeIssue("INVALID_ENVELOPE", safePointer(path, key));
    }
  }
  return undefined;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isValidDateTime(value: string): boolean {
  if (value.length > 40 || hasControlCharacter(value)) {
    return false;
  }
  const match = ISO_DATE_TIME.exec(value);
  if (match === null) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    !Number.isSafeInteger(year) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return false;
  }
  if (match[8] !== undefined) {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) {
      return false;
    }
  }
  return true;
}

function validateEnvelopeValue(
  value: unknown,
):
  | { readonly envelope: ImportEnvelope }
  | { readonly issue: ImportIssue } {
  if (!isRecord(value)) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/") };
  }
  const topIssue =
    checkAllowedKeys(
      value,
      [
        "envelopeVersion",
        "sourceKind",
        "capturedAt",
        "target",
        "adapter",
        "provenance",
        "originalDocumentVersion",
        "payload",
        "ignoredMetadata",
      ],
      "/",
    ) ??
    checkRequiredKeys(
      value,
      [
        "envelopeVersion",
        "sourceKind",
        "capturedAt",
        "target",
        "adapter",
        "provenance",
        "originalDocumentVersion",
        "payload",
      ],
      "/",
    );
  if (topIssue !== undefined) {
    return { issue: topIssue };
  }

  const envelopeVersion = value["envelopeVersion"];
  if (typeof envelopeVersion !== "string") {
    return { issue: makeIssue("INVALID_ENVELOPE", "/envelopeVersion") };
  }
  if (envelopeVersion !== IMPORT_ENVELOPE_VERSION) {
    return { issue: makeIssue("ENVELOPE_VERSION_UNSUPPORTED", "/envelopeVersion") };
  }

  const sourceKind = value["sourceKind"];
  if (typeof sourceKind !== "string") {
    return { issue: makeIssue("INVALID_ENVELOPE", "/sourceKind") };
  }
  if (!includesValue(IMPORT_SOURCE_KINDS, sourceKind)) {
    return { issue: makeIssue("SOURCE_KIND_UNSUPPORTED", "/sourceKind") };
  }

  const capturedAt = value["capturedAt"];
  if (typeof capturedAt !== "string" || !isValidDateTime(capturedAt)) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/capturedAt") };
  }

  const target = value["target"];
  if (!isRecord(target)) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/target") };
  }
  const targetIssue =
    checkAllowedKeys(target, ["kind", "version", "versionSource"], "/target") ??
    checkRequiredKeys(
      target,
      ["kind", "version", "versionSource"],
      "/target",
    );
  if (targetIssue !== undefined) {
    return { issue: targetIssue };
  }
  const targetKind = target["kind"];
  if (typeof targetKind !== "string") {
    return { issue: makeIssue("INVALID_ENVELOPE", "/target/kind") };
  }
  if (!includesValue(IMPORT_TARGET_KINDS, targetKind)) {
    return { issue: makeIssue("TARGET_KIND_UNSUPPORTED", "/target/kind") };
  }
  const targetVersion = target["version"];
  if (
    typeof targetVersion !== "string" ||
    !SAFE_LABEL.test(targetVersion)
  ) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/target/version") };
  }
  const targetVersionSource = target["versionSource"];
  if (
    typeof targetVersionSource !== "string" ||
    !includesValue(IMPORT_SAMPLE_SOURCES, targetVersionSource)
  ) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/target/versionSource") };
  }

  const adapter = value["adapter"];
  if (!isRecord(adapter)) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/adapter") };
  }
  const adapterIssue =
    checkAllowedKeys(adapter, ["profileId", "profileVersion"], "/adapter") ??
    checkRequiredKeys(adapter, ["profileId", "profileVersion"], "/adapter");
  if (adapterIssue !== undefined) {
    return { issue: adapterIssue };
  }
  const profileId = adapter["profileId"];
  const profileVersion = adapter["profileVersion"];
  if (typeof profileId !== "string" || !SAFE_LABEL.test(profileId)) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/adapter/profileId") };
  }
  if (typeof profileVersion !== "string" || !VERSION_STRING.test(profileVersion)) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/adapter/profileVersion") };
  }

  const provenance = value["provenance"];
  if (!isRecord(provenance)) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/provenance") };
  }
  const provenanceIssue =
    checkAllowedKeys(
      provenance,
      ["sampleSource", "sourceLabel"],
      "/provenance",
    ) ??
    checkRequiredKeys(
      provenance,
      ["sampleSource", "sourceLabel"],
      "/provenance",
    );
  if (provenanceIssue !== undefined) {
    return { issue: provenanceIssue };
  }
  const sampleSource = provenance["sampleSource"];
  if (
    typeof sampleSource !== "string" ||
    !includesValue(IMPORT_SAMPLE_SOURCES, sampleSource)
  ) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/provenance/sampleSource") };
  }
  const sourceLabel = provenance["sourceLabel"];
  if (typeof sourceLabel !== "string" || !SAFE_LABEL.test(sourceLabel)) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/provenance/sourceLabel") };
  }

  const originalDocumentVersion = value["originalDocumentVersion"];
  if (
    typeof originalDocumentVersion !== "string" ||
    !DOCUMENT_VERSION.test(originalDocumentVersion)
  ) {
    return {
      issue: makeIssue("INVALID_ENVELOPE", "/originalDocumentVersion"),
    };
  }

  let ignoredMetadata:
    | Readonly<Partial<Record<IgnoredMetadataKey, string>>>
    | undefined;
  if (hasOwn(value, "ignoredMetadata")) {
    const rawMetadata = value["ignoredMetadata"];
    if (!isRecord(rawMetadata)) {
      return { issue: makeIssue("INVALID_ENVELOPE", "/ignoredMetadata") };
    }
    const metadataIssue = checkAllowedKeys(
      rawMetadata,
      IGNORED_METADATA_KEYS,
      "/ignoredMetadata",
    );
    if (metadataIssue !== undefined) {
      return { issue: metadataIssue };
    }
    const metadata: Partial<Record<IgnoredMetadataKey, string>> = {};
    for (const key of IGNORED_METADATA_KEYS) {
      if (!hasOwn(rawMetadata, key)) {
        continue;
      }
      const entry = rawMetadata[key];
      if (
        typeof entry !== "string" ||
        entry.length > MAX_METADATA_VALUE_LENGTH ||
        hasControlCharacter(entry)
      ) {
        return {
          issue: makeIssue(
            "INVALID_ENVELOPE",
            safePointer("/ignoredMetadata", key),
          ),
        };
      }
      metadata[key] = entry;
    }
    ignoredMetadata = Object.freeze(metadata);
  }

  const payload = value["payload"];
  if (!isRecord(payload)) {
    return { issue: makeIssue("INVALID_ENVELOPE", "/payload") };
  }

  const envelope: ImportEnvelope = Object.freeze({
    envelopeVersion: IMPORT_ENVELOPE_VERSION,
    sourceKind: sourceKind as ImportSourceKind,
    capturedAt,
    target: Object.freeze({
      kind: targetKind as ImportTargetKind,
      version: targetVersion,
      versionSource: targetVersionSource as ImportSampleSource,
    }),
    adapter: Object.freeze({
      profileId,
      profileVersion,
    }),
    provenance: Object.freeze({
      sampleSource: sampleSource as ImportSampleSource,
      sourceLabel,
    }),
    originalDocumentVersion,
    payload: payload as KaspDocument,
    ...(ignoredMetadata === undefined ? {} : { ignoredMetadata }),
  });
  return { envelope };
}

function resolveProfile(
  envelope: ImportEnvelope,
  profiles: readonly ImportProfile[],
): { readonly profile: ImportProfile } | { readonly issue: ImportIssue } {
  const exact = selectImportProfile(envelope, profiles);
  if (exact !== undefined) {
    return { profile: exact };
  }
  const candidate = profiles.find(
    (profile) =>
      profile.profileId === envelope.adapter.profileId &&
      profile.profileVersion === envelope.adapter.profileVersion,
  );
  if (candidate === undefined) {
    return { issue: makeIssue("ADAPTER_UNSUPPORTED", "/adapter") };
  }
  if (candidate.sourceKind !== envelope.sourceKind) {
    return { issue: makeIssue("SOURCE_KIND_UNSUPPORTED", "/sourceKind") };
  }
  if (candidate.targetKind !== envelope.target.kind) {
    return { issue: makeIssue("TARGET_KIND_UNSUPPORTED", "/target/kind") };
  }
  if (candidate.targetVersion !== envelope.target.version) {
    return { issue: makeIssue("TARGET_VERSION_UNSUPPORTED", "/target/version") };
  }
  if (candidate.originalDocumentVersion !== envelope.originalDocumentVersion) {
    return {
      issue: makeIssue(
        "DOCUMENT_VERSION_UNSUPPORTED",
        "/originalDocumentVersion",
      ),
    };
  }
  return { issue: makeIssue("ADAPTER_UNSUPPORTED", "/adapter") };
}

function sanitizeSchemaPath(path: string): string {
  const parts = path.split("/").slice(1);
  const safe = parts.map((part) =>
    KNOWN_FIELD_NAMES.has(part) || /^[0-9]+$/.test(part) ? part : "<field>",
  );
  return (`/${safe.join("/")}` || "/").slice(0, 256);
}

function schemaIssueToImportIssue(issue: SchemaIssue): ImportIssue {
  const inner = sanitizeSchemaPath(issue.path);
  return makeIssue(
    issue.keyword === "additionalProperties"
      ? "UNKNOWN_FIELD"
      : "PAYLOAD_SCHEMA_INVALID",
    `/payload${inner === "/" ? "" : inner}`,
  );
}

function normalizeIssues(issues: readonly ImportIssue[]): readonly ImportIssue[] {
  const seen = new Set<string>();
  const unique: ImportIssue[] = [];
  for (const item of issues) {
    const key = `${item.code}|${item.path}|${item.limit ?? ""}|${item.length ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
    if (unique.length >= MAX_ISSUES) {
      break;
    }
  }
  unique.sort((left, right) => {
    if (left.path !== right.path) {
      return left.path < right.path ? -1 : 1;
    }
    if (left.code !== right.code) {
      return left.code < right.code ? -1 : 1;
    }
    return 0;
  });
  return Object.freeze(unique);
}

function unsupported(
  issues: readonly ImportIssue[],
): ImportResult {
  return Object.freeze({
    status: "unsupported_input" as const,
    issues: normalizeIssues(issues),
  });
}

/**
 * Strictly imports one explicitly supplied local JSON string or byte array.
 * It validates the neutral envelope, selects only an exact profile, checks
 * document/target versions, validates the payload against the provided schema
 * bundle, and returns a deterministic safe projection rather than raw input.
 */
export function importKaspDocument(
  input: string | Uint8Array,
  schema: SchemaBundle,
  profiles: readonly ImportProfile[] = NEUTRAL_IMPORT_PROFILES,
): ImportResult {
  const parsed = parseStrictImportJson(input);
  if (parsed.status !== "ok") {
    return unsupported(parsed.issues);
  }
  const envelopeResult = validateEnvelopeValue(parsed.value);
  if ("issue" in envelopeResult) {
    return unsupported([envelopeResult.issue]);
  }
  const envelope = envelopeResult.envelope;
  const profileResult = resolveProfile(envelope, profiles);
  if ("issue" in profileResult) {
    return unsupported([profileResult.issue]);
  }
  const profile = profileResult.profile;
  const payloadRecord = envelope.payload as Record<string, unknown>;

  if (!profile.allowedSourceLabels.includes(envelope.provenance.sourceLabel)) {
    return unsupported([
      makeIssue("SOURCE_LABEL_UNSUPPORTED", "/provenance/sourceLabel"),
    ]);
  }
  if (
    !profile.allowedSampleSources.includes(envelope.provenance.sampleSource)
  ) {
    return unsupported([
      makeIssue("PROVENANCE_UNSUPPORTED", "/provenance/sampleSource"),
    ]);
  }
  if (envelope.target.versionSource !== envelope.provenance.sampleSource) {
    return unsupported([
      makeIssue("PROVENANCE_MISMATCH", "/target/versionSource"),
    ]);
  }

  if (payloadRecord["schemaVersion"] !== profile.payloadSchemaVersion) {
    return unsupported([
      makeIssue("DOCUMENT_VERSION_UNSUPPORTED", "/payload/schemaVersion"),
    ]);
  }
  if (payloadRecord["kind"] !== profile.payloadKind) {
    return unsupported([
      makeIssue("PAYLOAD_KIND_UNSUPPORTED", "/payload/kind"),
    ]);
  }
  const payloadDataOrigin = payloadRecord["dataOrigin"];
  if (
    payloadDataOrigin !== undefined &&
    payloadDataOrigin !== envelope.provenance.sampleSource
  ) {
    return unsupported([
      makeIssue("PROVENANCE_MISMATCH", "/payload/dataOrigin"),
    ]);
  }
  const payloadTargetVersion = payloadRecord["targetVersion"];
  if (profile.requiresPayloadTargetVersion) {
    if (
      typeof payloadTargetVersion !== "string" ||
      payloadTargetVersion !== envelope.target.version
    ) {
      return unsupported([
        makeIssue("TARGET_VERSION_MISMATCH", "/payload/targetVersion"),
      ]);
    }
  } else if (
    payloadTargetVersion !== undefined &&
    (typeof payloadTargetVersion !== "string" ||
      payloadTargetVersion !== envelope.target.version)
  ) {
    return unsupported([
      makeIssue("TARGET_VERSION_MISMATCH", "/payload/targetVersion"),
    ]);
  }

  const payloadAdapter = payloadRecord["adapter"];
  if (!isRecord(payloadAdapter)) {
    return unsupported([
      makeIssue("PAYLOAD_ADAPTER_UNSUPPORTED", "/payload/adapter"),
    ]);
  }
  if (payloadAdapter["adapterVersion"] !== profile.payloadAdapterVersion) {
    return unsupported([
      makeIssue(
        "PAYLOAD_ADAPTER_UNSUPPORTED",
        "/payload/adapter/adapterVersion",
      ),
    ]);
  }
  if (
    payloadAdapter["sourceDocumentVersion"] !==
    profile.payloadSourceDocumentVersion
  ) {
    return unsupported([
      makeIssue(
        "DOCUMENT_VERSION_UNSUPPORTED",
        "/payload/adapter/sourceDocumentVersion",
      ),
    ]);
  }
  if (payloadAdapter["mappingStatus"] === "verified") {
    return unsupported([
      makeIssue(
        "MAPPING_STATUS_UNSUPPORTED",
        "/payload/adapter/mappingStatus",
      ),
    ]);
  }

  const validation = schema.validate(envelope.payload);
  if (!validation.valid) {
    const issues = validation.issues.map(schemaIssueToImportIssue);
    return unsupported(
      issues.length === 0
        ? [makeIssue("PAYLOAD_SCHEMA_INVALID", "/payload")]
        : issues,
    );
  }

  const output: NeutralImportOutput = Object.freeze({
    outputVersion: IMPORT_OUTPUT_VERSION,
    envelopeVersion: envelope.envelopeVersion,
    sourceKind: envelope.sourceKind,
    capturedAt: envelope.capturedAt,
    target: Object.freeze({
      kind: envelope.target.kind,
      version: envelope.target.version,
      versionSource: envelope.target.versionSource,
    }),
    adapter: Object.freeze({
      profileId: envelope.adapter.profileId,
      profileVersion: envelope.adapter.profileVersion,
    }),
    compatibility: profile.compatibility,
    provenance: Object.freeze({
      sampleSource: envelope.provenance.sampleSource,
      sourceLabel: envelope.provenance.sourceLabel,
    }),
    originalDocumentVersion: envelope.originalDocumentVersion,
    payload: profile.projectPayload(envelope.payload),
  });
  return Object.freeze({
    status: "imported" as const,
    output,
  });
}

/** Serializes the safe neutral projection with its fixed construction order. */
export function serializeNeutralImportOutput(
  output: NeutralImportOutput,
): string {
  return `${JSON.stringify(output, null, 2)}\n`;
}
