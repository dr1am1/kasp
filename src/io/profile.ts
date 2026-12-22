import type { KaspDocument } from "../schema.js";
import { DOCUMENT_VERSIONS } from "../version.js";
import {
  IMPORT_ENVELOPE_VERSION,
  type ImportEnvelope,
  type ImportProfile,
  type NeutralDraftPayload,
} from "./types.js";

export const NEUTRAL_DRAFT_PROFILE_ID = "kasp-neutral-draft";
export const NEUTRAL_DRAFT_PROFILE_VERSION = "1.0.0";
export const NEUTRAL_DRAFT_PAYLOAD_ADAPTER_VERSION = "0.1.0";
export const NEUTRAL_DRAFT_SOURCE_DOCUMENT_VERSION = DOCUMENT_VERSIONS.draft;
export const NEUTRAL_DRAFT_SOURCE_LABEL = "fixture-draft-v1";
export const NEUTRAL_DRAFT_SOURCE_KIND = "kasp_neutral_json" as const;
export const NEUTRAL_DRAFT_TARGET_KIND = "cli" as const;
export const NEUTRAL_DRAFT_TARGET_VERSION = "synthetic-kite-2026-12";

function conservativeMappingStatus(
  value: unknown,
): NeutralDraftPayload["adapter"]["mappingStatus"] {
  return value === "unknown" ? "unknown" : "assumed";
}

function projectDraftPayload(payload: KaspDocument): NeutralDraftPayload {
  const adapter = payload["adapter"] as Record<string, unknown>;
  const proposedTerms = payload["proposedTerms"] as Record<string, unknown>;
  return Object.freeze({
    schemaVersion: "kasp.draft.v1" as const,
    kind: "draft" as const,
    dataOrigin: payload["dataOrigin"] as NeutralDraftPayload["dataOrigin"],
    sourceType: "unapproved_draft" as const,
    baselineEligible: false as const,
    targetVersion: payload["targetVersion"] as string,
    adapter: Object.freeze({
      adapterVersion: adapter["adapterVersion"] as string,
      sourceDocumentVersion: adapter["sourceDocumentVersion"] as string,
      mappingStatus: conservativeMappingStatus(adapter["mappingStatus"]),
    }),
    proposedTerms: Object.freeze({
      currency: proposedTerms["currency"] as string,
      perCallLimit: proposedTerms["perCallLimit"] as string,
      totalLimit: proposedTerms["totalLimit"] as string,
      ttlSeconds: proposedTerms["ttlSeconds"] as number,
      paymentSource:
        proposedTerms[
          "paymentSource"
        ] as NeutralDraftPayload["proposedTerms"]["paymentSource"],
    }),
  });
}

/**
 * Conservative KASP-neutral draft profile derived from the repository's
 * synthetic draft fixture. It is not a verified kpass or Skills adapter.
 */
export const NEUTRAL_DRAFT_PROFILE: ImportProfile = Object.freeze({
  profileId: NEUTRAL_DRAFT_PROFILE_ID,
  profileVersion: NEUTRAL_DRAFT_PROFILE_VERSION,
  envelopeVersion: IMPORT_ENVELOPE_VERSION,
  sourceKind: NEUTRAL_DRAFT_SOURCE_KIND,
  targetKind: NEUTRAL_DRAFT_TARGET_KIND,
  targetVersion: NEUTRAL_DRAFT_TARGET_VERSION,
  originalDocumentVersion: DOCUMENT_VERSIONS.draft,
  payloadSchemaVersion: DOCUMENT_VERSIONS.draft,
  payloadKind: "draft",
  payloadAdapterVersion: NEUTRAL_DRAFT_PAYLOAD_ADAPTER_VERSION,
  payloadSourceDocumentVersion: NEUTRAL_DRAFT_SOURCE_DOCUMENT_VERSION,
  allowedSampleSources: Object.freeze(["synthetic"] as const),
  allowedSourceLabels: Object.freeze([NEUTRAL_DRAFT_SOURCE_LABEL] as const),
  mappingStatusCeiling: "assumed",
  requiresPayloadTargetVersion: true,
  compatibility: "kasp_neutral_sample_not_runtime_verified",
  replaceablePoints: Object.freeze([
    "target.kind and target.version (synthetic-kite-2026-12 here)",
    "sourceKind (kasp_neutral_json here)",
    "adapter.profileId and adapter.profileVersion when a reviewed real adapter is added",
    "payload.adapter.adapterVersion and sourceDocumentVersion (locked to 0.1.0 and kasp.draft.v1 here)",
    "allowed synthetic sample aliases and mapping-status ceiling",
    "payload field mapping once a public or user-provided redacted sample establishes it",
  ]),
  projectPayload: projectDraftPayload,
});

export const NEUTRAL_IMPORT_PROFILES: readonly ImportProfile[] = Object.freeze([
  NEUTRAL_DRAFT_PROFILE,
]);

/** Selects only an exact envelope/adapter/target/document profile match. */
export function selectImportProfile(
  envelope: ImportEnvelope,
  profiles: readonly ImportProfile[] = NEUTRAL_IMPORT_PROFILES,
): ImportProfile | undefined {
  return profiles.find(
    (profile) =>
      profile.envelopeVersion === envelope.envelopeVersion &&
      profile.sourceKind === envelope.sourceKind &&
      profile.profileId === envelope.adapter.profileId &&
      profile.profileVersion === envelope.adapter.profileVersion &&
      profile.targetKind === envelope.target.kind &&
      profile.targetVersion === envelope.target.version &&
      profile.originalDocumentVersion === envelope.originalDocumentVersion,
  );
}
