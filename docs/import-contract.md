# Conservative versioned import contract

D5 adds a pure, offline import layer and a neutral JSON output model. It does
not make KASP compatible with a real `kpass` or Skills output format, and it
does not add a CLI command, Markdown renderer, or exit-code projection.

The implementation lives in:

- `src/io/types.ts`: envelope, profile, issue, and neutral-output types;
- `src/io/profile.ts`: the KASP-neutral draft profile and exact selection;
- `src/io/import.ts`: bounded strict JSON parsing, envelope validation, payload
  schema validation, and deterministic neutral projection;
- `fixtures/import/v1/draft-envelope.json`: a synthetic sample envelope around
  the repository's existing synthetic draft document.

## Neutral envelope

The envelope version is `kasp.import.v1`. It is a KASP-neutral structure, not
an official KASP or Passport schema.

```json
{
  "envelopeVersion": "kasp.import.v1",
  "sourceKind": "kasp_neutral_json",
  "capturedAt": "2026-12-17T00:10:00Z",
  "target": {
    "kind": "cli",
    "version": "synthetic-kite-2026-12",
    "versionSource": "synthetic"
  },
  "adapter": {
    "profileId": "kasp-neutral-draft",
    "profileVersion": "1.0.0"
  },
  "provenance": {
    "sampleSource": "synthetic",
    "sourceLabel": "fixture-draft-v1"
  },
  "originalDocumentVersion": "kasp.draft.v1",
  "ignoredMetadata": {
    "captureTool": "synthetic-fixture-writer"
  },
  "payload": {
    "schemaVersion": "kasp.draft.v1",
    "kind": "draft"
  }
}
```

The fields are required except `ignoredMetadata`:

- `envelopeVersion`: exact KASP envelope version (`kasp.import.v1`).
- `sourceKind`: `kasp_neutral_json`, `cli_json`, or `skills_json`. The current
  profile accepts only `kasp_neutral_json`.
- `capturedAt`: an explicit ISO date-time supplied by the caller. KASP does
  not read the local clock.
- `target.kind`: target family, `cli` or `skills`.
- `target.version`: exact target CLI/Skills version string.
- `target.versionSource`: `synthetic`, `public_source`, or
  `user_provided_redacted`.
- `adapter.profileId` and `adapter.profileVersion`: exact profile identity and
  profile version.
- `provenance.sampleSource`: `synthetic`, `public_source`, or
  `user_provided_redacted`.
- `provenance.sourceLabel`: a bounded safe label (not a path or URL) naming
  the sample.
- `originalDocumentVersion`: the source document version, such as
  `kasp.draft.v1`.
- `payload`: a document validated by the existing `schemas/v1/kasp.schema.json`
  bundle.

`sourceKind` and `target.kind` are metadata, not evidence of compatibility.
In particular, a command flag such as `--output json`, a command name, or a
`_version`-looking string cannot select an adapter by itself.

## Profile and adapter selection

The only bundled profile is `kasp-neutral-draft` version `1.0.0`. It wraps the
repository's synthetic draft fixture shape:

- source kind: `kasp_neutral_json`;
- target kind/version: `cli` / `synthetic-kite-2026-12`;
- original document and payload schema: `kasp.draft.v1`;
- payload kind: `draft`;
- payload target version must equal the envelope target version;
- compatibility label: `kasp_neutral_sample_not_runtime_verified`.

Selection is exact. The importer requires all of the following to match one
registered profile and rejects otherwise:

1. `envelopeVersion`;
2. `sourceKind`;
3. `adapter.profileId` and `adapter.profileVersion`;
4. `target.kind` and `target.version`;
5. `originalDocumentVersion`;
6. payload `schemaVersion` and `kind`;
7. payload `targetVersion` when required or present.

There is no fallback, version range, best-effort parse, or downgrade. An
unknown envelope version, source kind, target kind/version, adapter identity,
document version, or payload kind returns
`status: "unsupported_input"` with a fixed issue code.

### Why this profile is not a CLI compatibility claim

The repository has no verified public raw `kpass`/Skills output structure that
can be treated as a stable JSON schema. The profile is a KASP-neutral sample
based on the synthetic draft document already in `fixtures/v1/valid/draft.json`.
It deliberately does not claim real CLI compatibility.

Replaceable points for a future verified adapter:

- `target.kind`, `target.version`, and `target.versionSource`;
- `sourceKind`;
- `adapter.profileId` and `adapter.profileVersion`;
- payload field mapping and profile projection, once a public-source or
  user-provided redacted sample establishes the semantics.

The `public_source` provenance value is supported for a future verified sample
with a locked source reference, but no such real sample is bundled here.
Dynamic samples in this repository are synthetic.

## Strict input rules and bounds

`importKaspDocument(input, schema, profiles?)` accepts only an explicitly
supplied JSON string or `Uint8Array`. It is a pure function: it does not read
files, dereference paths/URLs, read environment or credentials, inspect
Passport state, call `kpass`/`ksearch`, run subprocesses, use the network,
consult the clock, use randomness, or call a language model.

The parser is a strict JSON parser, not a wrapper around `JSON.parse`:

| Boundary | Limit / behavior | Error code |
| --- | --- | --- |
| Input bytes | 128 KiB (`MAX_IMPORT_BYTES`) | `INPUT_TOO_LARGE` |
| UTF-8 bytes | strict fatal decoding; bad bytes reject | `INVALID_UTF8` |
| JSON syntax / BOM / trailing data | malformed input rejects | `INVALID_JSON` |
| Duplicate object key | rejected at any nesting level | `DUPLICATE_KEY` |
| Nesting depth | 16 containers (`MAX_JSON_DEPTH`) | `MAX_DEPTH_EXCEEDED` |
| Object fields | 64 per object (`MAX_OBJECT_FIELDS`) | `MAX_FIELDS_EXCEEDED` |
| Total fields | 512 across the document (`MAX_TOTAL_FIELDS`) | `MAX_FIELDS_EXCEEDED` |
| Array items / records | 200 per array (`MAX_RECORDS`) | `MAX_RECORDS_EXCEEDED` |
| String length | 2048 UTF-16 code units (`MAX_STRING_LENGTH`) | `MAX_STRING_LENGTH_EXCEEDED` |
| Raw control characters | rejected while scanning strings | `CONTROL_CHARACTER` |

## Unknown field policy

Envelope objects use exact key allowlists at every level. Any unknown top-level
or nested envelope field is rejected with `status: "unsupported_input"` and
`UNKNOWN_FIELD`; it is never silently dropped.

Payloads are validated with the existing v1 JSON Schema, which uses
`additionalProperties: false`. An unknown payload field therefore produces
`UNKNOWN_FIELD`, not a partial import. A document with unknown required
semantics is never used for a later decision.

`ignoredMetadata` is the only non-business exception:

- its keys are restricted to `captureTool`, `captureNote`, and `displayLabel`;
- values must be strings of at most 256 characters without control characters;
- unknown keys inside `ignoredMetadata` are still rejected;
- values are never copied into the neutral output, errors, or reports.

It cannot contain or hide business fields such as terms, versions, targets, or
payload sections.

## Errors and privacy boundary

A result is either:

```ts
{ status: "imported", output: NeutralImportOutput }
```

or:

```ts
{ status: "unsupported_input", issues: ImportIssue[] }
```

An issue contains only a fixed `code`, a bounded safe `path`, and optional
`limit` / `length` numbers. It contains no raw input text, string values, key
names, messages, snippets, file paths, or URLs. Unsafe path segments are
replaced with `<field>`. Issues are deduplicated and sorted deterministically.

Fixed codes cover input syntax and bounds (`INPUT_TOO_LARGE`, `INVALID_UTF8`,
`INVALID_JSON`, `DUPLICATE_KEY`, `MAX_DEPTH_EXCEEDED`, `MAX_FIELDS_EXCEEDED`,
`MAX_RECORDS_EXCEEDED`, `MAX_STRING_LENGTH_EXCEEDED`, `CONTROL_CHARACTER`),
envelope shape and selection (`INVALID_ENVELOPE`, `UNKNOWN_FIELD`,
`ENVELOPE_VERSION_UNSUPPORTED`, `SOURCE_KIND_UNSUPPORTED`,
`TARGET_KIND_UNSUPPORTED`, `TARGET_VERSION_UNSUPPORTED`,
`TARGET_VERSION_MISMATCH`, `ADAPTER_UNSUPPORTED`,
`DOCUMENT_VERSION_UNSUPPORTED`, `PAYLOAD_KIND_UNSUPPORTED`), and payload
validation (`PAYLOAD_SCHEMA_INVALID`).

Envelope metadata that reaches output is restricted to bounded safe
identifiers and enums. Malicious text, control characters, path/URL/credential
shapes, and injection strings are rejected where schema rules apply and are
never echoed in error results. Paths and URLs are data only; they are never
dereferenced.

## Neutral JSON output

`serializeNeutralImportOutput(output)` renders the safe projection with two-space
indentation, a trailing newline, and this fixed field order:

1. `outputVersion` (`kasp.import-output.v1`)
2. `envelopeVersion`
3. `sourceKind`
4. `capturedAt` (from the envelope, not the current clock)
5. `target` (`kind`, `version`, `versionSource`)
6. `adapter` (`profileId`, `profileVersion`)
7. `compatibility`
8. `provenance` (`sampleSource`, `sourceLabel`)
9. `originalDocumentVersion`
10. `payload`

For the neutral draft profile, `payload` has the fixed order `schemaVersion`,
`kind`, `dataOrigin`, `sourceType`, `baselineEligible`, `targetVersion`,
`adapter` (`adapterVersion`, `sourceDocumentVersion`, `mappingStatus`), and
`proposedTerms` (`currency`, `perCallLimit`, `totalLimit`, `ttlSeconds`,
`paymentSource`). No other payload fields, ignored metadata, raw input strings,
auth values, query URLs, arbitrary task text, absolute paths, current-time
values, or random IDs are included. The projection contains no arrays today;
future profiles must define a deterministic array order.

Repeated calls with the same input produce byte-identical output. The output
and its nested objects are frozen, and the input string/byte array is not
mutated.

## Not implemented in D5

- No CLI `import`, `review`, or reconcile command wiring. `kasp` still only
  exposes the fixture validation skeleton and rejects `review` with exit code
  2.
- No `kasp.review.v1` report projection, Markdown output, or exit-code mapping
  (D6).
- No real CLI/Skills adapter, sample fetch, or runtime compatibility claim.
- No account, Passport, chain, or network verification.
