# Policy and draft review rules

D3 implements a pure local review of a parsed policy against an unapproved
draft. It does not call Passport, run `kpass`, read account state, or decide
which budget the target runtime will actually select.

D4 extends the same review with the [capability matrix](./capability-matrix.md)
and explicit payment-source evidence analysis. D3's numerical comparison
rules remain unchanged; the new fields can only add visibility and
`indeterminate` states.

`reviewPolicyAndDraft` performs no I/O and does not read the clock. Findings
are sorted by `ruleId`; arrays and output are frozen so repeated calls with the
same inputs produce the same JSON-able structure. The review never edits the
policy or draft in place.

## Comparison boundary

- Budget limits are compared only when their currency codes are exactly equal.
  Different currencies produce `not_comparable`; no exchange rate is inferred.
- Per-call, total, and TTL comparisons use the exact primitives from
  `src/money.ts`. A failed comparison produces `indeterminate`, never
  `within_declared_limits`.
- Equal limits are accepted. A draft limit below the policy limit is
  informational because it is more conservative than the user's declared
  ceiling.
- The review reports local observations. `local_only` means KASP's own rule;
  `unknown_for_version` means the target-version evidence is insufficient.
  D3 does not label any budget or payment-source rule `enforced`, because it
  has no runtime proof that the target rejects the operation.

Payment-source evidence and the capability matrix are described separately in
[capability-matrix.md](./capability-matrix.md). A missing source observation
is an unknown condition, not a reason to assume a session or Allowance.

## Rule identifiers

| Rule ID | Severity | Meaning |
| --- | --- | --- |
| `KASP-POLICY-001` | warning | Policy and draft target versions differ. |
| `KASP-POLICY-002` | warning | The policy trusted-copy evidence is missing or unknown. |
| `KASP-BUDGET-001` | warning | Policy and draft currencies differ; no comparison was made. |
| `KASP-BUDGET-002` | error | Draft per-call limit exceeds the policy limit. |
| `KASP-BUDGET-003` | error | Draft total limit exceeds the policy limit. |
| `KASP-BUDGET-004` | warning | A budget field could not be compared exactly. |
| `KASP-BUDGET-005` | info | Draft per-call limit is below the policy limit. |
| `KASP-BUDGET-006` | info | Draft total limit is below the policy limit. |
| `KASP-BUDGET-007` | info | Draft per-call limit equals the policy limit. |
| `KASP-BUDGET-008` | info | Draft total limit equals the policy limit. |
| `KASP-TTL-001` | error | Draft TTL exceeds the policy TTL limit. |
| `KASP-TTL-002` | warning | TTL values could not be compared. |
| `KASP-SOURCE-001` | error | Draft payment source is disallowed by the policy. |
| `KASP-SOURCE-002` | info | Draft source is allowed but is not the preferred source. |
| `KASP-SOURCE-003` | warning | Draft source is undetermined. |
| `KASP-DRAFT-001` | warning | The draft adapter mapping is assumed, not verified. |
| `KASP-DRAFT-002` | warning | The draft adapter mapping is unknown. |

## Report statuses

`budgetComparison` and `ttlComparison` are separate so one passing dimension
does not hide a hard conflict in another. `overallStatus` is one of:

- `no_local_conflict_in_covered_fields`: no hard error and no indeterminate
  comparison in the covered fields, with trusted policy evidence.
- `local_conflict_detected`: at least one hard local error exists.
- `indeterminate`: a comparison or policy-trust requirement was not met.

`outcome` describes whether the analysis completed under trusted or unverified
policy evidence. It is not an approval, and a `completed` analysis can still
contain hard conflicts in `overallStatus` and `findings`.

The internal result contains `policyId`, `targetVersion`,
`policyTrustStatus`, both comparisons, `overallStatus`, `outcome`, `findings`,
`coverage`, and `limitations`. `coverage.notModeled` lists D3 gaps such as
price buffers, call counts, rounding, routing cost, and quote assets; these are
not implicitly treated as passing. D6 adds the explicit offline projection in
[review-output.md](./review-output.md): JSON and Markdown share one frozen
projection object, with explicit `asOf`, schema-valid `review_report` output,
and a sanitized Markdown whitelist. D3 itself deliberately does not invent a
timestamp or a Markdown report.

A finding uses `sourceId` values `policy` or `draft` and JSON-pointer-like
paths into the corresponding input. These identify evidence locations, not
runtime enforcement.

## Not implemented in D3

- CLI `review` and the CLI exit-code contract in D3 itself (D6 provides the
  projection API; D9 wires the CLI with a strict request envelope and exit
  codes; see [cli.md](./cli.md)).
- Quote/asset comparison, call-count modeling, buffering, rounding, or
  cross-chain routing-cost aggregation.
- Input fields for price buffers, call counts, or rounding policies. Their
  absence is reported as missing coverage, not as a passing comparison.
- Any claim that Passport enforces these limits, or any payment execution.
