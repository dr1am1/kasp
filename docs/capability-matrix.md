# Capability matrix and payment-source analysis

D4 adds two deterministic, offline inputs to the D3 policy review:

- a capability matrix that classifies what the target evidence supports;
- a payment-source analysis that distinguishes user intent, draft claims,
  supplied evidence, and the still-unknown runtime source.

Neither module calls Passport, runs `kpass`, reads account state, or changes a
policy. All output is data only.

## Capability matrix

`constrainMatrix(targetVersion, evidence)` always includes these constraints
in a stable order:

1. `assetAllowlist`
2. `budget.perCallLimit`
3. `budget.totalLimit`
4. `endpointScope`
5. `paymentSource`
6. `protocolField`
7. `routingCost`
8. `taskSummary`
9. `ttl.seconds`

Each entry carries a `constraintClass`, `reason`, `sourceRef`,
`targetVersion`, and `kaspCanBlock: false`.

### Classes

- `enforced` means the supplied target-version evidence says the operation is
  rejected when the constraint is violated. It is not a claim that KASP
  independently executed or proved that behavior.
- `recorded_only` means the supplied evidence says the field is retained but
  does not establish rejection.
- `local_only` means the rule exists only in KASP or user policy.
- `unknown_for_version` means the target version is missing, conflicts, or has
  insufficient evidence.

The default matrix for every target version is conservative: all nine entries
are `unknown_for_version`. A caller must provide evidence for the exact
`targetVersion` to assign any other class. Evidence for another version, a
conflicting classification, or evidence without a target version is rejected.
No URL or license is invented in a `sourceRef`.

`endpointScope`, `assetAllowlist`, and `protocolField` remain unknown unless a
version-specific adapter supplies evidence. `taskSummary` is descriptive
context and is never an enforced intent. A matrix classification describes
evidence, not KASP's ability to block execution.

## Payment sources

`analyzePaymentSource` separates:

- the policy's preferred, allowed, and disallowed sources;
- the draft's proposed source (`allowance`, `separate_session`, `other`, or
  `undetermined`);
- evidence explicitly supplied by the caller;
- the runtime source, which is always `not_determined`.

Evidence states are `not_provided`, `consistent_with_draft`,
`inconsistent_with_draft`, `reported_unknown`, and `conflicting`. Missing
evidence is never replaced by the draft. A separate-session draft does not
prove that Allowance or other budgets are closed, so it always creates an
external confirmation condition. Disallowed sources and `other` preferences
also produce external conditions rather than a guessed budget selection.

`runtimeSource` is deliberately not inferred from the draft, a session name,
or a reported observation. The caller must confirm the target runtime and
account configuration outside KASP.

## Review integration

`reviewPolicyAndDraft` attaches both results to `ReviewDraft` as
`capabilityMatrix` and `paymentSourceAnalysis`. It also marks the input as
`unapproved_draft_not_approval_baseline`.

The overall status is `indeterminate` when:

- policy trust is not `trusted_copy_present`;
- policy and draft target versions differ;
- draft mapping is `assumed` or `unknown`;
- the draft source is `undetermined`;
- source evidence is missing, conflicting, inconsistent, or reports unknown.

Only a matching source observation can reach
`no_local_conflict_in_covered_fields`; that status still means only the
covered local fields and never an approval or runtime guarantee.

## Rule identifiers

| Rule ID | Meaning |
| --- | --- |
| `KASP-SOURCE-004` | No source evidence was supplied. |
| `KASP-SOURCE-005` | Supplied source evidence conflicts. |
| `KASP-SOURCE-006` | Source evidence mismatches the draft. |
| `KASP-SOURCE-007` | Source evidence reports an unknown source. |
| `KASP-CAPABILITY-001` | Supplied evidence classifies a capability as enforced. |
| `KASP-CAPABILITY-002` | Supplied evidence classifies a capability as recorded only. |
| `KASP-CAPABILITY-003` | Supplied evidence classifies a capability as local only. |
| `KASP-CAPABILITY-004` | Capability is unknown for the target version. |

D4 does not implement CLI projection, Markdown rendering, a live capability
probe, account-state retrieval, or a claim that any supplied classification
was independently verified in production.
