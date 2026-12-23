# KASP review report

- Schema: kasp\.review\.v1
- Rule set: kasp\.review\-rules/1
- As of (UTC): 2026\-12\-21T00:00:00Z
- Project: 0\.1\.0
- Data origin: synthetic
- Policy ID: policy\-synthetic\-review\-output
- Policy trust: trusted\_copy\_present
- Target: synthetic\-kite\-2026\-12
- Baseline: unapproved\_draft\_not\_approval\_baseline (imported draft, not an approval)
- Outcome: completed
- Budget comparison: within\_declared\_limits
- TTL comparison: within\_declared\_limit
- Overall status: indeterminate
- Authorization: not granted; no approval parameters, payment execution, or shell commands are produced.

## Coverage

Compared:

- adapter\.mappingStatus
- budget\.perCallLimit
- budget\.totalLimit
- paymentSource
- ttl\.seconds

Not modeled:

- callCount
- priceBuffer
- quoteAsset
- rounding
- routingCost

## Findings


- KASP\-BUDGET\-006 (info, local\_only): Draft total limit is more conservative than the user&#39;s declared limit\.
  - Expected: policy /budgetLimits/totalLimit
  - Actual: draft /proposedTerms/totalLimit

- KASP\-BUDGET\-007 (info, local\_only): Draft per\-call limit equals the user&#39;s declared per\-call limit\.
  - Expected: policy /budgetLimits/perCallLimit
  - Actual: draft /proposedTerms/perCallLimit

- KASP\-DRAFT\-001 (warning, unknown\_for\_version): Draft mapping is assumed, not verified; the comparison is local and version\-bounded\.
  - Expected: draft /adapter/adapterVersion
  - Actual: draft /adapter/mappingStatus

## Capabilities

- assetAllowlist: unknown\_for\_version (target synthetic\-kite\-2026\-12) — No generic asset allowlist is established for the target version\.
- budget\.perCallLimit: unknown\_for\_version (target synthetic\-kite\-2026\-12) — No target\-version evidence in this offline review proves runtime rejection\.
- budget\.totalLimit: unknown\_for\_version (target synthetic\-kite\-2026\-12) — No target\-version evidence in this offline review proves runtime rejection\.
- endpointScope: unknown\_for\_version (target synthetic\-kite\-2026\-12) — Endpoint\-scope enforcement is unknown without target\-version evidence\.
- paymentSource: unknown\_for\_version (target synthetic\-kite\-2026\-12) — KASP cannot determine or block the payment source at runtime\.
- protocolField: unknown\_for\_version (target synthetic\-kite\-2026\-12) — No generic delegation protocol field is established\.
- routingCost: unknown\_for\_version (target synthetic\-kite\-2026\-12) — No runtime guarantee is established by the target\-version baseline\.
- taskSummary: unknown\_for\_version (target synthetic\-kite\-2026\-12) — A task summary is explanatory text, not an enforcement rule\.
- ttl\.seconds: unknown\_for\_version (target synthetic\-kite\-2026\-12) — No target\-version evidence in this offline review proves runtime rejection\.

## Payment source

- Preferred: separate\_session
- Allowed: other, separate\_session
- Disallowed: allowance
- Draft source: separate\_session
- Evidence status: consistent\_with\_draft
- Reported source: separate\_session
- Runtime source: not\_determined

External conditions:

- confirm\_disallowed\_budgets\_unavailable: The target runtime must be separately checked for use of budget sources the user disallowed\.
- confirm\_other\_budgets\_not\_used: A separate\-session draft does not prove that Allowance or other budgets are closed\.

## Limitations

- Baseline: unapproved\_draft\_not\_approval\_baseline; the imported draft is not an approval\.
- Capability assetAllowlist: unknown\_for\_version; reason: No generic asset allowlist is established for the target version\.
- Capability budget\.perCallLimit: unknown\_for\_version; reason: No target\-version evidence in this offline review proves runtime rejection\.
- Capability budget\.totalLimit: unknown\_for\_version; reason: No target\-version evidence in this offline review proves runtime rejection\.
- Capability endpointScope: unknown\_for\_version; reason: Endpoint\-scope enforcement is unknown without target\-version evidence\.
- Capability paymentSource: unknown\_for\_version; reason: KASP cannot determine or block the payment source at runtime\.
- Capability protocolField: unknown\_for\_version; reason: No generic delegation protocol field is established\.
- Capability routingCost: unknown\_for\_version; reason: No runtime guarantee is established by the target\-version baseline\.
- Capability taskSummary: unknown\_for\_version; reason: A task summary is explanatory text, not an enforcement rule\.
- Capability ttl\.seconds: unknown\_for\_version; reason: No target\-version evidence in this offline review proves runtime rejection\.
- Coverage compared: adapter\.mappingStatus, budget\.perCallLimit, budget\.totalLimit, paymentSource, ttl\.seconds\.
- Coverage not modeled: callCount, priceBuffer, quoteAsset, rounding, routingCost\.
- Draft mapping is not verified for the target runtime\.
- KASP compared user\-declared policy fields with an unapproved draft; it does not approve or execute it\.
- Overall status: indeterminate; budget comparison: within\_declared\_limits; TTL comparison: within\_declared\_limit\.
- Payment\-source and budget findings are local checks, not proof of Passport enforcement\.
- Review output does not authorize payment, create approval parameters, or invoke shell commands\.
- Rule set: kasp\.review\-rules/1; KASP local rules only\.
