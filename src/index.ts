export {
  DOCUMENT_VERSIONS,
  PROJECT_VERSION,
  SCHEMA_FAMILY,
  SCHEMA_REVISION,
  SOURCE_LOCK_VERSION,
} from "./version.js";
export {
  createSchemaBundle,
  loadSchema,
  loadSchemaBundle,
  readSchemaVersion,
  type KaspDocument,
  type SchemaBundle,
  type SchemaIssue,
  type SchemaValidationResult,
} from "./schema.js";
export {
  loadFixtureManifest,
  parseFixtureManifest,
  validateFixtures,
  type FixtureEntry,
  type FixtureManifest,
  type FixtureResult,
} from "./fixtures.js";

