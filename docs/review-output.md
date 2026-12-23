# Offline review report projection

D6 adds a deterministic, offline projection for the result of
`reviewPolicyAndDraft`. It does not change D3/D4 review rules or recreate the
rule engine. The projection layer lives in `src/review/` and exposes:

- `projectReviewOutput(review, options)` — returns one frozen `ReviewOutput`
  object shared by the JSON and Markdown serializers.
- `serializeReviewJson(output)` — returns the schema-valid `kasp.review.v1`
  `review_report` JSON with a trailing newline.
- `serializeReviewMarkdown(output)` — returns the whitelist Markdown
  projection with a trailing newline.
- `ReviewOutputError` — fixed error codes `AS_OF_INVALID` and
  `DATA_ORIGIN_INVALID`; messages never include the rejected value.

`ReviewOutput` carries both the shared projection model (`ruleSetVersion`,
`asOf`, `dataOrigin`, `baselineStatus`, `policyId`, `coverage`, `capabilities`,
`paymentSource`, statuses, and the safe `report`) and the rendered Markdown
string. JSON reads `report` from that same object; Markdown renders the same
object through a fixed whitelist. The projection and its nested arrays are
frozen, and inputs are not mutated.

## Scope and CLI status

D6 implements the projection API and its pure-function tests only. It does not
wire a `review` command, add D7 exit codes, implement approval-baseline models,
or implement `reconcile`. The existing CLI still reports that `review` and
`reconcile` are not implemented and exits with code 2. No shell command,
network call, credential read, account operation, or payment authorization is
introduced.

## Explicit time, versions, and data origin

- `asOf` is required and must be an explicit valid UTC calendar timestamp
  ending in `Z` (including valid leap days). It is copied to
  `report.generatedAt`. The projection never reads the system clock.
- `dataOrigin` is one of `synthetic`, `public_source`,
  `user_provided_redacted`, `derived`, or `unknown`; it defaults to `derived`.
  The golden fixture explicitly uses `synthetic`.
- `REVIEW_RULE_SET_VERSION` is fixed at `kasp.review-rules/1`.
- The projection generates no random IDs. The package and schema versions are
  not changed by D6.

## Imported draft versus review

Every projected result explicitly marks:

- `baselineStatus: "unapproved_draft_not_approval_baseline"`
- `importedDraft: true`
- `reviewIsApproval: false`
- `authorizesPayment: false`
- `generatesShellCommands: false`

These facts are also repeated in `report.policyAssessment.note`, the report
limitations, and the Markdown header. The review compares a user-declared
policy with an unapproved draft; it does not turn the draft into an approval
baseline, create authorization parameters, approve payment, or invoke a shell.

## JSON projection and schema boundary

The JSON serializer emits the existing `kasp.review.v1` `review_report`
definition from `schemas/v1/kasp.schema.json`. No fields outside that schema
are added. Because that schema has no dedicated structured fields for rule-set
version, baseline label, coverage, capability reasons, overall status, or TTL
comparison, the projection encodes them as safe strings in the schema's
existing `policyAssessment.note` and `limitations` fields. Findings use the
schema's `ruleId`, severity, constraint class, expected/actual source, and
message fields. Constraints use the capability matrix's constraint ID, class,
target version, and evidence source. The rich `ReviewOutput` object keeps the
same facts as structured fields for programmatic use and for Markdown.

Schema compatibility note: the `reviewReport` schema requires that, when
policy trust is not `trusted_copy_present`, `budgetComparison` is not
`within_declared_limits` and is not the schema-excluded `indeterminate` value.
D3 can produce `within_declared_limits` with an unverified policy and can
produce `indeterminate` for failed comparisons. The projection therefore keeps
the D3 value in `ReviewOutput.budgetComparison` but reports `not_evaluated` in
the schema JSON, adding a limitation explaining the downgrade. Markdown reads
the same safe `report.budgetComparison` value, so it never displays an
unverified or indeterminate comparison as within limits. No D3 rule is
rewritten, and an unverified or indeterminate comparison is never upgraded.

## Deterministic ordering and bounds

Object keys are emitted in the fixed order defined by the interfaces and
literal construction. JSON uses two-space indentation and one trailing
newline. Arrays are canonicalized as follows before serialization:

- `findings`: sorted by rule ID, then severity, constraint class, expected
  source ID/path, actual source ID/path, and message; at most 64 entries.
- `constraints`: sorted by constraint ID, then class, target version, source
  ID, and evidence path; at most 64 entries.
- `capabilities`: sorted by constraint ID and the remaining projection fields;
  at most 64 entries.
- `limitations`: deduplicated and sorted; at most 32 entries, each at most 256
  characters.
- `coverage.compared`, `coverage.notModeled`, payment-source
  `allowed`/`disallowed`, and external conditions: deduplicated/sorted, with
  coverage capped at 64 entries per list and conditions at 32.
- Finding messages are capped at 512 characters, policy IDs and source IDs at
  128, evidence paths at 256, and target versions at 64.

The Markdown output is capped at 128 KiB (`MAX_MARKDOWN_BYTES`) and appends a
fixed truncation note when a report would exceed the cap. Truncation is
deterministic for the same input.

## Sanitization and privacy boundary

Both JSON text fields and Markdown use the shared sanitizer in
`src/review/sanitize.ts`. Before output, untrusted display text is stripped of
ANSI escapes, C0/C1 and Unicode format/control/bidirectional characters,
script/style blocks, HTML tags, Markdown link syntax, URLs, absolute Windows,
UNC, common POSIX paths, and general multi-segment POSIX absolute paths such
as `/custom/file.txt`, credential/token header shapes, long token-like hex
strings, and email addresses. Long strings are bounded before and after
redaction. Markdown additionally HTML-escapes and backslash-escapes Markdown
special characters, so no active links or raw markup are produced.

The report uses only fixed KASP fields and sanitized values. It does not emit
raw task text, query URLs, credential values, absolute filesystem paths, or
arbitrary payloads. Controlled `evidencePath` fields use an explicit JSON
Pointer policy: only known KASP root segments (for example `budgetLimits`,
`proposedTerms`, `adapter`, `capabilityMatrix`, and `reportedSource`) with
safe bounded segments are accepted; other values fall back to a fixed pointer
or `/unknown`. They are not filesystem paths and are never resolved against the
filesystem. Natural-language mentions of command-like words are not treated as
executable instructions: KASP generates no shell command, and the report only
guarantees display-safe, bounded, redacted field values. Invalid
timestamp/origin errors return fixed messages without echoing the rejected
input.

## Fixtures and verification boundary

The golden input and outputs are synthetic:

- `fixtures/review/v1/synthetic-review.input.json`
- `fixtures/review/v1/synthetic-review.report.json`
- `fixtures/review/v1/synthetic-review.report.md`

`tests/review/output.test.ts` checks byte-stable JSON/Markdown output, schema
validity, canonical sorting, input immutability, same-source JSON/Markdown
projection, explicit UTC validation, draft-versus-review labeling, malicious
text/URL/ANSI/bidi/path/credential negatives, length limits and truncation, and
the absence of network, clock, randomness, shell, or credential-path
references in the projection source.

These fixtures demonstrate KASP's own neutral review-report projection. They
do not claim compatibility with an official Kite CLI/Skills JSON format, and
no official runtime interface is verified by D6. The optional real CLI/Skills
adapter remains outside this scope.
