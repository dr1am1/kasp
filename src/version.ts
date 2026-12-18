import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const PROJECT_VERSION = "0.1.0";
export const SCHEMA_FAMILY = "kasp.schema";
export const SCHEMA_REVISION = "1.0.0";
export const SOURCE_LOCK_VERSION = "kasp.sources/1";

export const DOCUMENT_VERSIONS = Object.freeze({
  policy: "kasp.policy.v1",
  serviceQuote: "kasp.quote.v1",
  draft: "kasp.draft.v1",
  approvalBaseline: "kasp.approval.v1",
  activityPage: "kasp.activity.v1",
  reviewReport: "kasp.review.v1",
  reconcileReport: "kasp.reconcile.v1",
});

export interface VersionManifest {
  projectVersion: string;
  schemaFamily: string;
  schemaRevision: string;
  sourceLockVersion: string;
  node: string;
  documentVersions: {
    policy: string;
    service_quote: string;
    draft: string;
    approval_baseline: string;
    activity_page: string;
    review_report: string;
    reconcile_report: string;
  };
}

export async function readVersionManifest(packageRoot: string): Promise<VersionManifest> {
  return JSON.parse(
    await readFile(join(packageRoot, "VERSION.json"), "utf8"),
  ) as VersionManifest;
}

export async function readLockedSources(packageRoot: string): Promise<unknown> {
  return JSON.parse(
    await readFile(join(packageRoot, "sources.lock.json"), "utf8"),
  ) as unknown;
}

