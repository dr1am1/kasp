# Offline CLI, synthetic demo, packaging, and CI

D9 wires the deterministic offline commands `kasp review` and
`kasp reconcile` to the existing D3-D8 APIs, adds clearly labelled synthetic
end-to-end samples, and adds an install/pack smoke check plus a Node 22 CI
workflow. It does not add an official `kpass`/Skills adapter, contact any real
service, read credentials, or publish a package. D10 hardening is not included.

Evidence level: this is **KASP's own offline schema and unit/integration
evidence**, not a verified runtime integration. The synthetic samples and
reports do not prove Passport enforcement, chain finality, or real account
behavior.

## Commands

```sh
kasp validate-fixtures
kasp review --input <file> [--format json|markdown]
kasp reconcile --input <file> [--format json]
kasp --help
```

- `--input` is required and names exactly one explicit local file. `review`
  defaults to `--format json`; `--format markdown` emits the D6 whitelist
  Markdown. `reconcile` emits only JSON; requesting Markdown is rejected with
  exit code 2.
- No command reads the clock, environment variables, credentials, or other
  process state for its result. Time and target versions are explicit fields
  in the input request.
- Input paths that look like URLs (`http:`, `https:`, `file:`, `data:`, etc.)
  or UNC/network paths (`\\...`, `//...`) are rejected with
  `CLI_PATH_UNSUPPORTED`. KASP does not dereference URLs or filesystem paths
  found inside JSON documents; they remain untrusted string data.
- Duplicate options, unknown options, extra positionals, and multiple input
  files are rejected with `CLI_USAGE`. `validate-fixtures` rejects extra
  arguments.

## Versioned CLI request envelopes

The CLI adds two strict KASP-neutral request envelopes on top of the D5 strict
JSON parser and the D1 schema bundle. They are not official CLI formats.

### `kasp.cli-review.v1`

```json
{
  "inputVersion": "kasp.cli-review.v1",
  "asOf": "2026-12-21T00:00:00Z",
  "expectedTargetVersion": "synthetic-kite-2026-12",
  "dataOrigin": "synthetic",
  "policy": { "schemaVersion": "kasp.policy.v1", "kind": "policy", "...": "..." },
  "draft": { "schemaVersion": "kasp.draft.v1", "kind": "draft", "...": "..." },
  "reviewOptions": {
    "capabilityEvidence": [],
    "paymentSourceEvidence": []
  }
}
```

Only these top-level fields are allowed; `reviewOptions` is optional but its
own keys are also an exact allowlist. Rules:

- `asOf` must be an explicit valid UTC timestamp ending in `Z`.
- `expectedTargetVersion` must be a valid target-version token, and the
  `targetVersion` of both `policy` and `draft` must match it exactly.
- `policy` and `draft` must validate against the v1 schema for their kind and
  version. Unknown policy/draft fields are rejected with `UNKNOWN_FIELD`; they
  are never dropped.
- `dataOrigin` is one of `synthetic`, `public_source`, `user_provided_redacted`,
  `derived`, `unknown`. For a concrete origin (not `derived`), each embedded
  document's `dataOrigin` must match it, otherwise `PROVENANCE_MISMATCH`.
- Policy `trust.trustedCopyStatus` maps conservatively to the D3 input:
  `present` → `trusted_copy_present`; unknown source → `unknown`; otherwise
  `unverified`. KASP does not upgrade unverified/unknown trust.
- `reviewOptions.paymentSourceEvidence` entries have exactly `reportedSource`,
  `observedAt`, and `sourceRef { sourceId, evidencePath }`. `observedAt` must
  be an explicit UTC timestamp, `sourceId` must match the identifier pattern,
  and `evidencePath` must be a non-whitespace `/` JSON-pointer-like path.
- `reviewOptions.capabilityEvidence` entries have exactly `constraintId`,
  `targetVersion`, `constraintClass`, `reason`, and
  `sourceRef { sourceId, locator }`. `targetVersion` must equal the request
  target, `taskSummary` cannot be `enforced`, and free text is bounded and
  rejected if it contains control/format characters. D6 still replaces
  explicit capability free text with fixed display text.
- Option arrays are capped at 32 entries each.

### `kasp.cli-reconcile.v1`

```json
{
  "inputVersion": "kasp.cli-reconcile.v1",
  "asOf": "2026-12-17T02:05:00Z",
  "expectedTargetVersion": "synthetic-kite-2026-12",
  "official": { "...": "optional kasp.approval.v1 official baseline" },
  "claim": { "...": "optional kasp.approval.v1 user_claim" },
  "draft": { "...": "optional kasp.draft.v1 draft" },
  "policy": { "...": "optional kasp.policy.v1 policy (never a baseline)" },
  "scope": {
    "targetVersion": "synthetic-kite-2026-12",
    "serviceIds": ["service-synthetic-weather"],
    "sessionIds": ["session-synthetic-001"],
    "assetBindings": [
      {
        "currency": "USDC",
        "chain": "synthetic-chain",
        "assetId": "synthetic-usdc-6",
        "decimals": 6
      }
    ],
    "timeWindow": {
      "from": "2026-12-17T00:00:00Z",
      "to": "2026-12-17T02:00:00Z"
    }
  },
  "activityPages": [
    { "schemaVersion": "kasp.activity.v1", "kind": "activity_page", "...": "..." }
  ]
}
```

`inputVersion`, `asOf`, `expectedTargetVersion`, and `activityPages` are
required. Unknown root fields are rejected with `UNKNOWN_FIELD`. Unknown fields
inside `scope`, `scope.assetBindings[]`, or `scope.timeWindow` are likewise
rejected with `UNKNOWN_FIELD`. Embedded baseline/policy/draft/activity
documents are handed to D7/D8 schema and version validation; an invalid
embedded document produces a schema-valid `kasp.reconcile.v1` report with
conclusion `unsupported_input` and exit code 2. Explicit scope time windows are
query filters; they never widen a baseline TTL.

## Shared strict parsing and bounds

Both request envelopes are parsed by D5's `parseStrictImportJson`, so the same
conservative limits apply before any command logic runs:

| Boundary | Limit / behavior | Error code |
| --- | --- | --- |
| Input file bytes | 128 KiB (`MAX_IMPORT_BYTES`) | `INPUT_TOO_LARGE` |
| UTF-8 bytes | strict fatal decoding | `INVALID_UTF8` |
| JSON syntax / BOM / trailing data | rejected | `INVALID_JSON` |
| Duplicate JSON key | rejected at every level | `DUPLICATE_KEY` |
| Nesting depth | 16 containers | `MAX_DEPTH_EXCEEDED` |
| Object fields | 64 per object | `MAX_FIELDS_EXCEEDED` |
| Total fields | 512 | `MAX_FIELDS_EXCEEDED` |
| Array items | 200 per array (option lists also capped at 32; D8 caps pages at 32) | `MAX_RECORDS_EXCEEDED` |
| String length | 2048 UTF-16 code units | `MAX_STRING_LENGTH_EXCEEDED` |
| Raw control characters | rejected in strings | `CONTROL_CHARACTER` |

Number tokens must be exact safe integers as defined by D5. The schema bundle
then checks document structure, patterns, enums, and document versions. An
unsupported `inputVersion`, document `schemaVersion`, kind, target, or adapter
is rejected exactly; there is no best-effort parse.

## Error output and privacy

For any input or usage failure before a report exists, the CLI writes nothing
to stdout and writes a deterministic error object to stderr. For invocation
errors it also appends the fixed usage text. The error object contains only
fixed issue codes, fixed safe JSON-pointer-like paths, and optional numeric
`limit`/`length` summaries:

```json
{
  "status": "unsupported_input",
  "issues": [
    {
      "code": "UNKNOWN_FIELD",
      "path": "/policy"
    }
  ]
}
```

Raw payload text, unknown key names, string values, file contents, and
filesystem paths are never included. Internal exceptions are mapped to fixed
codes such as `CLI_INTERNAL_ERROR` / `CLI_REVIEW_FAILED`; raw exception
messages are not printed. Successful reports are the schema-fixed D6/D8
outputs. They contain no absolute paths, current time, random IDs, credentials,
query URLs, or arbitrary task text. All timestamps come from explicit input.

## Exit codes

### `kasp review`

| Exit code | Name | Meaning |
| --- | --- | --- |
| `0` | `no_local_conflict_in_covered_fields` | Trusted policy, completed review, at least one covered check passed without hard local errors, and no indeterminate condition remains. Not an approval or safety verdict. |
| `1` | `local_conflict_detected` | At least one exported `error` local finding exists. Hard conflicts are not hidden by another indeterminate comparison. |
| `2` | `unsupported_input` | CLI usage, file I/O, size/format/version/schema/request validation, or review projection failure. |
| `3` | `indeterminate` | Unverified/unknown policy trust, unmapped/unknown comparison, capability/source evidence gaps, or any other non-conflict indeterminate result. |

The golden synthetic review input exits 3 because the draft adapter mapping is
`assumed` and covered checks do not prove runtime enforcement. `kasp review`
never treats the draft as an approval baseline.

### `kasp reconcile`

The CLI returns the D8 conclusion exit code unchanged:

| Exit code | Conclusion |
| --- | --- |
| `0` | `no_discrepancy_in_covered_fields` |
| `1` | `discrepancy_detected` |
| `2` | `unsupported_input` |
| `3` | `indeterminate` |

Coverage and baseline limitations remain in the report; a subset result is
never an account-wide compliance claim, and a `user_claim` baseline is not an
official authorization check.

## Synthetic end-to-end examples

`fixtures/cli/v1/` contains clearly labelled synthetic requests:

- `review-input.json` reproduces the existing D6 synthetic review golden report
  byte-for-byte in both JSON and Markdown (exit code 3).
- `reconcile-input.json` contains a synthetic `user_claim` baseline, two
  synthetic activity pages, and explicit scope evidence. It produces the
  deterministic `reconcile-report.json` (exit code 0) with
  `baselineType: user_claim`, `coverage.scope: subset`, `pagesProvided: 2`,
  `recordsExamined: 3`, and no findings.

Run the reproducible demo from the repository:

```sh
npm run demo
```

It invokes the built CLI twice per case in a clean environment (no credential
variables), verifies byte-for-byte determinism against the synthetic goldens
and schema validity, and writes generated outputs under the gitignored
`reports/` directory. All sample identifiers, providers, targets, and records
are synthetic; none are real `kpass`/Skills exports.

## Pack install smoke test and CI

`npm run smoke:pack` builds the project, packs the tarball with `npm pack`, and
installs it into a clean temporary consumer directory outside the repository.
The phases are intentionally separated:

1. **Dependency preparation**: `npm pack` plus
   `npm install --offline --ignore-scripts --no-audit --no-fund --no-package-lock <tarball>`
   in the temporary consumer. It uses the local npm cache and performs no
   registry request.
2. **Runtime**: the installed package's `bin.kasp` target is invoked from the
   consumer directory with a minimal clean environment (no tokens/session
   variables) and a preload that records and denies network, DNS, and
   subprocess APIs. The runtime phase runs:
   - `validate-fixtures` against the installed schema/fixtures;
   - `review --format json` and `--format markdown` on the installed synthetic
     fixture, comparing bytes to the installed golden and running twice for
     determinism;
   - `reconcile --format json` on the installed two-page fixture, comparing
     bytes to the installed golden twice;
   - invalid-version and URL-shaped-path negatives that must exit 2 without
     echoing raw values or paths;
   - checks that the deny marker was never written and that the consumer
     directory file snapshot did not change (the runtime writes no files).

`.github/workflows/ci.yml` runs on Node 22 (`node-version: "22"`) with
`npm ci`, `npm run check`, `npm run demo`, and `npm run smoke:pack`.
CI results are only claimed when the workflow actually runs. Local handoff
verification for this change was executed on the locally installed Node
`v24.19.0`, which is outside the declared `engines` range `>=22 <23`; the CI
workflow is the Node 22 check and its real result is recorded externally.

## Not implemented in D9

- No D10 hardening, property/regression expansion discovered by D9, or release
  tagging.
- No real `kpass`/Skills command execution, adapter, network call, account or
  Passport read, credential handling, payment approval, or funds operation.
- No package publication or remote-service integration.
