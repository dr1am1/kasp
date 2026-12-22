import type { KaspDocument } from "../schema.js";

export const IMPORT_ENVELOPE_VERSION = "kasp.import.v1";
export const IMPORT_OUTPUT_VERSION = "kasp.import-output.v1";

export const MAX_IMPORT_BYTES = 128 * 1024;
export const MAX_JSON_DEPTH = 16;
export const MAX_OBJECT_FIELDS = 64;
export const MAX_TOTAL_FIELDS = 512;
export const MAX_RECORDS = 200;
export const MAX_STRING_LENGTH = 2048;

export const IMPORT_LIMITS = Object.freeze({
  maxBytes: MAX_IMPORT_BYTES,
  maxDepth: MAX_JSON_DEPTH,
  maxObjectFields: MAX_OBJECT_FIELDS,
  maxTotalFields: MAX_TOTAL_FIELDS,
  maxRecords: MAX_RECORDS,
  maxStringLength: MAX_STRING_LENGTH,
} as const);

export const IMPORT_SOURCE_KINDS = Object.freeze([
  "kasp_neutral_json",
  "cli_json",
  "skills_json",
] as const);
export type ImportSourceKind = (typeof IMPORT_SOURCE_KINDS)[number];

export const IMPORT_SAMPLE_SOURCES = Object.freeze([
  "synthetic",
  "public_source",
  "user_provided_redacted",
] as const);
export type ImportSampleSource = (typeof IMPORT_SAMPLE_SOURCES)[number];

export const IMPORT_TARGET_KINDS = Object.freeze(["cli", "skills"] as const);
export type ImportTargetKind = (typeof IMPORT_TARGET_KINDS)[number];

export const IGNORED_METADATA_KEYS = Object.freeze([
  "captureTool",
  "captureNote",
  "displayLabel",
] as const);
export type IgnoredMetadataKey = (typeof IGNORED_METADATA_KEYS)[number];

export const IMPORT_ERROR_CODES = Object.freeze([
  "INPUT_TOO_LARGE",
  "INVALID_UTF8",
  "INVALID_JSON",
  "DUPLICATE_KEY",
  "MAX_DEPTH_EXCEEDED",
  "MAX_FIELDS_EXCEEDED",
  "MAX_RECORDS_EXCEEDED",
  "MAX_STRING_LENGTH_EXCEEDED",
  "CONTROL_CHARACTER",
  "NON_INTEGER_NUMBER",
  "UNSAFE_NUMBER",
  "INVALID_ENVELOPE",
  "UNKNOWN_FIELD",
  "ENVELOPE_VERSION_UNSUPPORTED",
  "SOURCE_KIND_UNSUPPORTED",
  "TARGET_KIND_UNSUPPORTED",
  "TARGET_VERSION_UNSUPPORTED",
  "TARGET_VERSION_MISMATCH",
  "ADAPTER_UNSUPPORTED",
  "PAYLOAD_ADAPTER_UNSUPPORTED",
  "DOCUMENT_VERSION_UNSUPPORTED",
  "PAYLOAD_KIND_UNSUPPORTED",
  "PAYLOAD_SCHEMA_INVALID",
  "MAPPING_STATUS_UNSUPPORTED",
  "PROVENANCE_UNSUPPORTED",
  "PROVENANCE_MISMATCH",
  "SOURCE_LABEL_UNSUPPORTED",
] as const);
export type ImportErrorCode = (typeof IMPORT_ERROR_CODES)[number];

export interface ImportIssue {
  readonly code: ImportErrorCode;
  readonly path: string;
  readonly limit?: number;
  readonly length?: number;
}

export interface ImportTarget {
  readonly kind: ImportTargetKind;
  readonly version: string;
  readonly versionSource: ImportSampleSource;
}

export interface ImportAdapterRef {
  readonly profileId: string;
  readonly profileVersion: string;
}

export interface ImportProvenance {
  readonly sampleSource: ImportSampleSource;
  readonly sourceLabel: string;
}

export interface ImportEnvelope {
  readonly envelopeVersion: typeof IMPORT_ENVELOPE_VERSION;
  readonly sourceKind: ImportSourceKind;
  readonly capturedAt: string;
  readonly target: ImportTarget;
  readonly adapter: ImportAdapterRef;
  readonly provenance: ImportProvenance;
  readonly originalDocumentVersion: string;
  readonly payload: KaspDocument;
  readonly ignoredMetadata?: Readonly<Partial<Record<IgnoredMetadataKey, string>>>;
}

export type ImportCompatibility = "kasp_neutral_sample_not_runtime_verified";

export interface NeutralDraftPayload {
  readonly schemaVersion: "kasp.draft.v1";
  readonly kind: "draft";
  readonly dataOrigin:
    | "synthetic"
    | "public_source"
    | "user_provided_redacted"
    | "derived"
    | "unknown";
  readonly sourceType: "unapproved_draft";
  readonly baselineEligible: false;
  readonly targetVersion: string;
  readonly adapter: {
    readonly adapterVersion: string;
    readonly sourceDocumentVersion: string;
    readonly mappingStatus: "verified" | "assumed" | "unknown";
  };
  readonly proposedTerms: {
    readonly currency: string;
    readonly perCallLimit: string;
    readonly totalLimit: string;
    readonly ttlSeconds: number;
    readonly paymentSource:
      | "allowance"
      | "separate_session"
      | "other"
      | "undetermined";
  };
}

export type NeutralImportPayload = NeutralDraftPayload;

export interface NeutralImportOutput {
  readonly outputVersion: typeof IMPORT_OUTPUT_VERSION;
  readonly envelopeVersion: typeof IMPORT_ENVELOPE_VERSION;
  readonly sourceKind: ImportSourceKind;
  readonly capturedAt: string;
  readonly target: ImportTarget;
  readonly adapter: ImportAdapterRef;
  readonly compatibility: ImportCompatibility;
  readonly provenance: ImportProvenance;
  readonly originalDocumentVersion: string;
  readonly payload: NeutralImportPayload;
}

export interface ImportProfile {
  readonly profileId: string;
  readonly profileVersion: string;
  readonly envelopeVersion: typeof IMPORT_ENVELOPE_VERSION;
  readonly sourceKind: ImportSourceKind;
  readonly targetKind: ImportTargetKind;
  readonly targetVersion: string;
  readonly originalDocumentVersion: string;
  readonly payloadSchemaVersion: string;
  readonly payloadKind: string;
  readonly payloadAdapterVersion: string;
  readonly payloadSourceDocumentVersion: string;
  readonly allowedSampleSources: readonly ImportSampleSource[];
  readonly allowedSourceLabels: readonly string[];
  readonly mappingStatusCeiling: "assumed";
  readonly requiresPayloadTargetVersion: boolean;
  readonly compatibility: ImportCompatibility;
  readonly replaceablePoints: readonly string[];
  readonly projectPayload: (payload: KaspDocument) => NeutralImportPayload;
}

export type StrictJsonResult =
  | { readonly status: "ok"; readonly value: unknown }
  | { readonly status: "unsupported_input"; readonly issues: readonly ImportIssue[] };

export type ImportResult =
  | { readonly status: "imported"; readonly output: NeutralImportOutput }
  | { readonly status: "unsupported_input"; readonly issues: readonly ImportIssue[] };
