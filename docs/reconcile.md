# Offline activity coverage and reconciliation

D8 adds a pure, offline reconciliation API in `src/reconcile/`, with D10
hardening for cross-page transformations and duplicate-status edge cases. It consumes the
D7 baseline decision and one or more `kasp.activity.v1` pages, checks coverage
and exact activity facts, and emits a deterministic `kasp.reconcile.v1`
`reconcile_report` JSON document. D9 wires this JSON to the `kasp reconcile`
CLI through a strict `kasp.cli-reconcile.v1` request envelope; reconcile
Markdown output remains unimplemented. See
[cli.md](./cli.md) for the CLI contract.

## Public API

- `reconcileActivity(input)` — returns one frozen `ReconcileOutput` containing
  the D7 `BaselineDecision`, conclusion, exit code, coverage, findings,
  limitations, and schema-valid `report`.
- `serializeReconcileJson(output)` — serializes `output.report` with two-space
  indentation and one trailing newline.
- `reconcileExitCode(conclusion)` — returns the fixed exit code for a
  conclusion.
- `RECONCILE_EXIT_CODES`, `RECONCILE_EXIT_CODE_NAMES`,
  `RECONCILE_RULE_IDS`, `RECONCILE_RULE_SET_VERSION` — fixed constants.
- Types: `ReconcileInput`, `ReconcileOutput`, `KaspReconcileReport`,
  `ReconcileScopeEvidence`, `ReconcileAssetBinding`, `ReconcileTimeWindow`,
  `ReconcileFindingReport`, and related types.

`ReconcileInput` requires an explicit UTC `asOf`, an exact
`expectedTargetVersion`, an `activityPages` array, and a schema validator
(`loadSchemaBundle(...)`). It may also contain `official`/`claim`/`draft`
documents for D7 and an optional `policy`. The function performs no I/O, reads
no clock, environment, network, or process state, and does not mutate inputs.

## Baseline and policy separation

- The baseline is selected only through D7's `selectApprovalBaseline`.
  `official_post_approval`, `user_claim`, and `none` remain distinct.
- A `user_claim` is checked only as a claim. It is never described as an
  official authorization reconciliation.
- A `policy` may be supplied for validation only. It is never substituted for
  an approval baseline, and policy limits are not used as baseline terms.
- A missing or unusable baseline produces `indeterminate` or
  `unsupported_input`; a policy cannot rescue it.

## External scope and conversion evidence

Activity pages do not contain the baseline's service/session/asset mapping.
Therefore a caller may provide explicit `scope` evidence:

```ts
interface ReconcileScopeEvidence {
  targetVersion: string;          // must equal expected and baseline target
  serviceIds: string[];           // explicit services in scope
  sessionIds: string[];           // explicit sessions associated with baseline
  assetBindings: {
    currency: string;             // exact baseline currency code
    chain: string;
    assetId: string;
    decimals: number;
  }[];
  timeWindow?: { from: string; to: string }; // required for user_claim
}
```

Rules:

- Missing scope, empty service/session sets, target mismatch, missing asset
  binding, or ambiguous duplicate bindings produce `indeterminate`.
- Checks are decoupled: a missing asset binding blocks only amount comparison;
  associated records are still checked for payment source and time. Unknown or
  unassociated records are not used to report false source/amount mismatches.
- Source and time qualification is evaluated per occurrence before duplicate
  grouping. A record on an incompatible-provenance page, a page whose
  `exportedAt` is in the future, or a page whose `exportedAt` precedes
  `occurredAt` is excluded from trusted spend and difference checks and cannot
  overwrite or manufacture a trusted discrepancy. Future-export pages retain a
  `KASP-RECONCILE-010` finding and are excluded before grouping; a separate
  future-only input is `indeterminate`. Payment-source discrepancies are only
  derived from time-trusted, associated records; an untrusted record alone
  yields `indeterminate`.
- Asset comparison requires exact `chain`, `assetId`, and `decimals` equality.
  A matching `symbol` is ignored and never used to infer conversion.
- Atomic amounts are converted with exact decimal arithmetic; per-call and
  total checks use exact `BigInt`/decimal comparisons. No floating point or
  implicit currency/asset conversion is used.
- Official baselines use the D7 `approvedAt <= occurredAt < expiresAt` window.
  `user_claim` has no approval time; it requires an explicit external
  `scope.timeWindow` (`from <= occurredAt <= to`) and never infers a window
  from `transcribedAt`.
- A claim `scope.timeWindow` is a query filter, not an approval TTL. It cannot
  widen `terms.ttlSeconds`: a window longer than the baseline TTL or an
  observed activity span longer than the TTL is `indeterminate`. Claim window
  findings reference `/scope/timeWindow`, never a nonexistent claim expiry.
  A claim record outside the external query window is a scope mismatch
  (`indeterminate`), not proof of a claim discrepancy, and is excluded from
  spend checks. Official records outside the official approval window remain
  explicit discrepancies.
- A record must not occur after its page's `source.exportedAt`; such a
  contradiction is `indeterminate` and the record is excluded from trusted
  spend checks.
- A record without `serviceId` or `sessionId`, or with an ID outside the
  declared scope, is not associated and cannot pass.
- Payment source must match the baseline terms; undetermined values remain
  indeterminate.
- Record status: `observed` records are checked and summed; `failed` records
  are excluded from spend checks; missing/`unknown` status is indeterminate.
- No valid observed record, or no comparable record, cannot produce
  `no_discrepancy_in_covered_fields`.
- A comparable nonnegative subset can establish a lower bound. If its exact
  sum exceeds the total limit, `discrepancy_detected` is reported even when
  unassociated, untrusted, or unconvertible records were excluded; the report
  states that the total is only a lower bound, never a complete total.

## Provenance isolation

- Synthetic and non-synthetic sources are isolated. A synthetic page cannot
  corroborate or accumulate with a non-synthetic baseline, and vice versa.
- Pages whose `dataOrigin` class is incompatible with the baseline are
  excluded from trusted spend and difference checks and produce a
  `KASP-RECONCILE-010` finding plus a coverage limitation.
- Mixing synthetic and non-synthetic pages in one input is explicitly reported
  as `indeterminate`; pages are not accumulated across the boundary. Matching
  non-synthetic baseline/page provenance remains eligible for normal checks.

## Coverage and pagination

The report distinguishes the provider's claim from actual coverage:

- `coverage.providerCoverageClaim` is `none`, `subset`, or `complete` based on
  the pages' `declaredScope`.
- `coverage.scope` is `subset` whenever pages are provided and `unknown` when
  none are provided. Even a provider `complete` claim is not reported as an
  account-wide complete ledger.

Checks include:

- Page numbers: duplicate pages, missing pages for a declared complete claim,
  and out-of-order page input (reported and normalized, not silently ignored).
- Page record count versus `recordsOnPage`; `totalRecords` changes, missing
  totals for a complete claim, and totals smaller than the examined records.
- `truncated`, `hasNextPage`, and missing `nextCursor` whenever a page
  declares a next page; any page with `declaredScope: unknown` is
  `indeterminate` (even when other pages declare `subset` or complete), and
  mixed `subset`/`declared_complete_by_provider` declarations are treated as a
  subset with an `indeterminate` finding. A trusted discrepancy still takes
  priority over these coverage gaps.
- Provider consistency, `source.exportedAt` validity/future time, and
  `redaction` state (`partial` is limited to visible fields; `unknown` is
  indeterminate).
- Duplicate event IDs are grouped by ID, not by first occurrence. Exact
  duplicates are counted once and force `indeterminate`, including identical
  `failed` duplicates; conflicting records
  sharing an ID are excluded from deterministic spend and difference checks
  regardless of page/order, while other trusted records continue to be
  checked. Duplicate events never inflate spend totals. Status is part of the
  conflict comparison: an `observed` and a `failed` record sharing an ID are a
  status conflict and are excluded as indeterminate, not treated as a passing
  or failed single event. A standalone `failed` record remains excluded.
- Grouping happens after source/time qualification, so untrusted duplicate
  occurrences are ignored rather than becoming the group representative.
  Coverage counts still reflect all unique record IDs, and global source/time
  anomalies remain reported.
- Evidence source IDs use the semantic page number (`activity-page-N`) rather
  than the caller's array index, so page reordering does not create spurious
  source-reference drift. An out-of-order input still receives the explicit
  page-order finding.

## Findings, privacy, and bounds

- Every finding uses a stable `KASP-RECONCILE-0xx` rule ID, severity,
  `local_only` constraint class, fixed source IDs, fixed evidence paths, and a
  fixed message.
- No raw record IDs, provider names, amounts, URLs, credentials, or arbitrary
  task text are copied into findings or limitations.
- Findings are sorted error-first and capped at 64; when truncated, a fixed
  limitation records the omitted count. The conclusion is computed before
  truncation and is never lost.
- Coverage and report limitations are deduplicated, sorted, and capped at 32
  strings of at most 256 characters.
- Output is frozen and deterministic for the same input and explicit `asOf`.

## Conclusion priority and exit codes

When defects coexist, the conclusion priority is:

1. `unsupported_input` — schema/version/input/limit failure, including invalid
   baseline, policy, activity structure, or invalid timestamps.
2. `discrepancy_detected` — an explicit contradiction in a mapped, covered
   record (per-call, lower-bound total, payment source, or time window).
   Coverage gaps or excluded records do not erase a clear discrepancy; they
   are still reported in limitations.
3. `indeterminate` — missing/unusable baseline, missing scope/association or
   asset binding, coverage/pagination defects, unknown status, incomparable
   units, future/invalid activity timing, or no valid observed records.
4. `no_discrepancy_in_covered_fields` — only when the baseline is usable, at
   least one valid observed record was mapped and checked, all covered checks
   passed, and no indeterminate condition remains. It still means only the
   provided covered fields; it is not full account compliance or chain proof.

| Conclusion | Exit code |
| --- | --- |
| `no_discrepancy_in_covered_fields` | `0` |
| `discrepancy_detected` | `1` |
| `unsupported_input` | `2` |
| `indeterminate` | `3` |

## Stable rule IDs

| Rule ID | Meaning |
| --- | --- |
| `KASP-RECONCILE-001` | Baseline unavailable/unsupported. |
| `KASP-RECONCILE-002` | Input/page/schema/limit unsupported. |
| `KASP-RECONCILE-003` | Duplicate page number. |
| `KASP-RECONCILE-004` | Missing page for complete claim. |
| `KASP-RECONCILE-005` | Out-of-order page input. |
| `KASP-RECONCILE-006` | `recordsOnPage` mismatch. |
| `KASP-RECONCILE-007` | `totalRecords` missing/changed/mismatch. |
| `KASP-RECONCILE-008` | Coverage claim/pagination/truncation unsupported. |
| `KASP-RECONCILE-009` | Duplicate or conflicting event ID. |
| `KASP-RECONCILE-010` | Provider/redaction/export-time/provenance issue. |
| `KASP-RECONCILE-011` | Scope target/association evidence missing or mismatched. |
| `KASP-RECONCILE-012` | Service association missing/outside scope. |
| `KASP-RECONCILE-013` | Session association missing/outside scope. |
| `KASP-RECONCILE-014` | Asset binding missing/mismatch or asset metadata invalid. |
| `KASP-RECONCILE-015` | Payment source unknown or mismatch. |
| `KASP-RECONCILE-016` | Activity time invalid/future/outside window. |
| `KASP-RECONCILE-017` | Per-call limit exceeded. |
| `KASP-RECONCILE-018` | Total limit exceeded or not computable. |
| `KASP-RECONCILE-019` | Record status invalid/unknown or no valid records. |
| `KASP-RECONCILE-020` | Policy invalid or separated from baseline. |

## Trust boundary and scope limits

- A selected baseline is a user-provided record. Schema validity, labels,
  digests, and timestamps do not prove authenticity, authorization, delivery,
  or on-chain finality.
- Activity pages are user-provided subsets; provider coverage claims are
  self-declared and not independently verified.
- KASP does not access transaction hashes, RPCs, URLs, account state, or
  credentials, and does not generate shell commands or move funds.
- D8 did not itself implement CLI wiring, Markdown output, or packaging; D9
  adds the CLI JSON wiring, synthetic demo, pack smoke test, and Node 22 CI.
  D10 adds local cross-page and CLI metamorphic regression coverage, but real
  `kpass`/Skills compatibility claims remain out of scope.
