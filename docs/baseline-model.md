# Approval baseline and claim model

D7 adds a pure, offline baseline determination API in `src/baseline/`. It is
intended for D8 reconciliation, which is not implemented here. It does not
select a baseline by guessing, does not inspect activity records, and does not
turn a successful parse into a claim of compliance.

## Public API

- `selectApprovalBaseline(input)` — validates the provided official record,
  user claim, and optional draft against the v1 schema and KASP's exact checks,
  then returns one frozen `BaselineDecision`.
- `compareBaselineTerms(left, right)` — compares validated terms using exact
  decimal, TTL, currency, and payment-source equality.
- `baselineExitCode(decision)` — returns the decision's documented exit code.
- `BASELINE_EXIT_CODES`, `BASELINE_RESERVED_EXIT_CODES`,
  `BASELINE_EXIT_CODE_NAMES`, `BASELINE_RULE_SET_VERSION` — fixed constants.
- Types: `BaselineDecision`, `BaselineSelection`, `BaselineType`,
  `BaselineReason`, `BaselineReasonCode`, `BaselineTermsSnapshot`,
  `BaselineEvaluationInput`, and related status/origin types.

`BaselineEvaluationInput` requires an explicit UTC `asOf` (ending in `Z`), an
exact `expectedTargetVersion`, and a schema validator
(`loadSchemaBundle(...)`). The API reads no files, network, environment, clock,
or process state. Input objects are not mutated.

## Baseline classes

| Label | Meaning | Usable for |
| --- | --- | --- |
| `official_post_approval` | A user-provided `kasp.approval.v1` record with `baselineType: official_post_approval`, an explicit source/digest shape, `approvedAt`, and valid terms. | D8 comparison against the provided record; still not proof of authenticity or real authorization. |
| `user_claim` | A user-transcribed `kasp.approval.v1` document with `baselineType: user_claim`, `claimedBy: user` / `attestation: user_declared` per schema. | Claim checking only. Never an official approval baseline or compliance conclusion. |
| `none` | No usable official record or claim was selected. Candidate presence and origins are reported only in `observed`. | D8 must not infer a baseline or convert activity checks into official compliance. |

The schema version is exact (`kasp.approval.v1`); unknown versions, wrong
`kind`/`baselineType`, missing required fields, and mixed source labels are
`unsupported_input` (exit code 2). A draft is never selected, even if it sets
`baselineEligible: true`; that case is rejected as
`BASELINE_DRAFT_AS_BASELINE`.

## Selection rules

1. If an official record and a claim are both present and valid, both target
   versions must match the expected target and their terms must be exactly
   equal, the claim must not be transcribed before the official `approvedAt`,
   and their provenance classes must be compatible. Equal terms and compatible
   timing/class select the official record with `claimCorroborated: true`;
   conflicting terms are `indeterminate` with `BASELINE_SOURCE_CONFLICT`,
   a claim earlier than approval is `indeterminate` with
   `BASELINE_CLAIM_TIME_CONFLICT`, and a synthetic/non-synthetic mix is
   `indeterminate` with `BASELINE_CLAIM_ORIGIN_CONFLICT`. None of these
   corroboration checks proves that the claim and official record describe
   the same approval.
2. A valid official record alone is selected as `official_post_approval`.
3. A valid claim alone is selected as `user_claim`; the decision explicitly
   sets `officialComplianceAssessed: false` and includes
   `CLAIM_ACCEPTED_NOT_OFFICIAL`.
4. No official record or claim yields `none`/`indeterminate` with
   `BASELINE_MISSING`. A valid draft alongside that state adds
   `BASELINE_DRAFT_EXCLUDED`.
5. Any provided document with an unknown/mismatched target, unsupported
   document version, invalid schema shape, invalid timestamp, or invalid exact
   terms is rejected rather than skipped. This includes the optional draft:
   its target version and `proposedTerms` are validated even when an official
   record is present.

When no baseline is selected, `baselineType` is always `none`; the decision
does not keep a rejected candidate label. `observed` records which documents
were provided and their validated `dataOrigin` labels (or `null`), so callers
can still see that an official or claim candidate was present.

`official_post_approval` requires the exact `approvedAt` and
`source.retrievedAt` order (`approvedAt <= retrievedAt <= asOf`), valid
calendar UTC timestamps ending in `Z`, and derives
`expiresAt = approvedAt + ttlSeconds`. If
`asOf` is at or after the derived expiry, the decision remains selected but
adds `BASELINE_EXPIRED` as a warning; D8 decides the effect on each activity
record's time window. Claim transcription time must not be after `asOf`.

Timestamp precision is bounded to milliseconds. Non-zero fractional digits
beyond three decimal places (for example `.0009`) are rejected as
`BASELINE_TIME_INVALID` rather than truncated. Exact millisecond comparisons
apply to `asOf`, `approvedAt`, `source.retrievedAt`, `transcribedAt`, and the
derived expiry boundary. Claim corroboration also requires
`transcribedAt >= approvedAt`.

The API accepts already-parsed JSON values; strict text parsing and duplicate
key rejection remain the D5 import layer's responsibility.

Terms are checked with `assertCurrency`, `parseDecimal`, `assertBudgetLimits`
(`perCallLimit <= totalLimit`), and bounded integer TTL `1..31536000`. A
payment source of `undetermined` is preserved with
`BASELINE_PAYMENT_SOURCE_UNKNOWN` rather than guessed.

## Reason codes and privacy

All reason messages are fixed constants; they never include rejected values,
source IDs, artifact digests, URLs, or arbitrary task text. The decision
exposes only boolean observations, validated terms, normalized timestamps,
the validated target version, fixed source aliases, and reason codes. Raw
documents are not copied into the decision.

Relevant codes include:

- `BASELINE_FIELDS_MISSING`, `BASELINE_DOCUMENT_UNSUPPORTED`,
  `BASELINE_TARGET_MISMATCH`, `BASELINE_TIME_INVALID`,
  `BASELINE_TIME_ORDER_INVALID`, `BASELINE_TIME_FUTURE`,
  `BASELINE_TERMS_INVALID`, `BASELINE_SOURCE_CONFLICT`,
  `BASELINE_CLAIM_TIME_CONFLICT`, `BASELINE_CLAIM_ORIGIN_CONFLICT`,
  `BASELINE_DRAFT_AS_BASELINE`, `BASELINE_DRAFT_EXCLUDED`,
  `BASELINE_MISSING`, `BASELINE_EXPIRED`, `BASELINE_PAYMENT_SOURCE_UNKNOWN`.
- Informational codes: `OFFICIAL_RECORD_ACCEPTED`,
  `CLAIM_ACCEPTED_NOT_OFFICIAL`, `CLAIM_CORROBORATES_OFFICIAL`.

## Exit code mapping

| Status | Exit code | Meaning |
| --- | --- | --- |
| `resolved` | `0` | A baseline or claim target was selected; this is not a compliance finding. Expired TTL is a warning and remains resolved. |
| `unsupported_input` | `2` | Structure, version, target, fields, terms, invalid/non-UTC/sub-millisecond timestamps, or out-of-order timestamps are unsupported/invalid. |
| `indeterminate` | `3` | No usable baseline: missing baseline, future timestamp, conflicting sources, or failed claim corroboration. |
| reserved | `1` | Reserved for a future `discrepancy_detected` conclusion; D7 never emits it. |

The mapping is a pure API contract for D8. D7 does **not** wire a CLI
command; the existing CLI still reports `review`/`reconcile` as not
implemented and exits 2. No Markdown projection or D8 activity comparison is
added here.

## Trust boundary

A selected baseline is a user-provided record. Schema validity, a
`baselineType` label, an artifact digest, and a correct timestamp do not prove
that the provider issued it, that its terms were actually approved, or that
payment was authorized. Synthetic and self-attested data cannot prove real
authorization. Synthetic evidence cannot corroborate a non-synthetic record,
and equal terms do not prove that a claim and an official record describe the
same approval. Candidate origins are exposed in `observed` even when no
baseline is selected. Every decision carries `authenticityVerified: false`,
`authorizationProven: false`, `officialComplianceAssessed: false`,
`reviewIsApproval: false`, and `authorizesPayment: false`.

D7 does not read credentials, call Passport/`kpass`/`ksearch`, use a language
model, or generate shell commands. D8 will consume the selected terms,
target version, normalized timestamps, and expiry to reconcile activity
records, and must preserve the baseline label in its report.
