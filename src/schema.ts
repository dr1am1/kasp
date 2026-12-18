import { readFile } from "node:fs/promises";
import { join } from "node:path";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { ErrorObject, Options, ValidateFunction } from "ajv";

const Ajv2020 = Ajv2020Module as unknown as new (
  options?: Options,
) => { compile(schema: object): ValidateFunction };
type AjvInstance = { compile(schema: object): ValidateFunction };
const addFormats = addFormatsModule as unknown as (ajv: unknown) => unknown;

export interface SchemaIssue {
  path: string;
  keyword: string;
  message: string;
}

export interface SchemaValidationResult {
  valid: boolean;
  issues: SchemaIssue[];
}

export interface KaspDocument {
  schemaVersion: string;
  kind: string;
  [key: string]: unknown;
}

export interface SchemaBundle {
  validate(value: unknown): SchemaValidationResult;
}

interface SchemaDefinition {
  kind: string;
  schemaVersion: string;
  baselineType?: string;
  definition: string;
}

const KIND_TO_DEFINITION: readonly SchemaDefinition[] = [
  { kind: "policy", schemaVersion: "kasp.policy.v1", definition: "policy" },
  { kind: "service_quote", schemaVersion: "kasp.quote.v1", definition: "serviceQuote" },
  { kind: "draft", schemaVersion: "kasp.draft.v1", definition: "draft" },
  {
    kind: "approval_baseline",
    schemaVersion: "kasp.approval.v1",
    baselineType: "official_post_approval",
    definition: "approvalOfficial",
  },
  {
    kind: "approval_baseline",
    schemaVersion: "kasp.approval.v1",
    baselineType: "user_claim",
    definition: "approvalClaim",
  },
  { kind: "activity_page", schemaVersion: "kasp.activity.v1", definition: "activityPage" },
  { kind: "review_report", schemaVersion: "kasp.review.v1", definition: "reviewReport" },
  { kind: "reconcile_report", schemaVersion: "kasp.reconcile.v1", definition: "reconcileReport" },
];

function normalizeError(error: ErrorObject): SchemaIssue {
  return {
    path: error.instancePath || "/",
    keyword: error.keyword,
    message: error.message ?? "schema validation failed",
  };
}

function createAjv(): AjvInstance {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: "log",
    allowUnionTypes: false,
  });
  addFormats(ajv);
  return ajv;
}

function buildValidator(ajv: AjvInstance, schema: object): ValidateFunction {
  return ajv.compile(schema);
}

function selectDefinition(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const kind = record["kind"];
  const schemaVersion = record["schemaVersion"];
  const baselineType = record["baselineType"];
  return KIND_TO_DEFINITION.find(
    (candidate) =>
      candidate.kind === kind &&
      candidate.schemaVersion === schemaVersion &&
      (candidate.baselineType === undefined || candidate.baselineType === baselineType),
  )?.definition;
}

export function createSchemaBundle(schema: object): SchemaBundle {
  const ajv = createAjv();
  const defs = (schema as { $defs?: Record<string, object> }).$defs ?? {};
  const validatorsByDefinition = new Map<string, ValidateFunction>();
  for (const definition of new Set(
    KIND_TO_DEFINITION.map((candidate) => candidate.definition),
  )) {
    if (!(definition in defs)) {
      throw new TypeError(`schema definition is missing: ${definition}`);
    }
    validatorsByDefinition.set(
      definition,
      buildValidator(ajv, {
        $id: `https://kasp.local/schemas/v1/${definition}.json`,
        $defs: defs,
        $schema: "https://json-schema.org/draft/2020-12/schema",
        oneOf: [{ $ref: `#/$defs/${definition}` }],
      }),
    );
  }
  const fallbackValidator = buildValidator(ajv, schema);

  return {
    validate(value: unknown): SchemaValidationResult {
      const definition = selectDefinition(value);
      const validator =
        definition === undefined
          ? fallbackValidator
          : validatorsByDefinition.get(definition);
      if (validator === undefined) {
        return {
          valid: false,
          issues: [
            {
              path: "/",
              keyword: "schemaVersion",
              message: "unsupported document kind or version",
            },
          ],
        };
      }
      const valid = validator(value);
      return {
        valid,
        issues: valid
          ? []
          : (validator.errors ?? []).map(normalizeError),
      };
    },
  };
}

export async function loadSchema(packageRoot: string): Promise<object> {
  const path = join(packageRoot, "schemas", "v1", "kasp.schema.json");
  return JSON.parse(await readFile(path, "utf8")) as object;
}

export async function loadSchemaBundle(packageRoot: string): Promise<SchemaBundle> {
  return createSchemaBundle(await loadSchema(packageRoot));
}

export function readSchemaVersion(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const version = (value as Record<string, unknown>)["schemaVersion"];
  return typeof version === "string" ? version : undefined;
}

