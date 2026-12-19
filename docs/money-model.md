# Money, TTL, and routing-cost model

D2 implements exact local comparisons without converting currencies or
inventing prices.

## Amounts

- User limits and Passport policy limits are bounded decimal strings with an
  explicit currency. They are parsed with `BigInt` and aligned only inside the
  same currency.
- Service quotes and routing costs are non-negative integer atomic amounts
  with `chain`, `assetId`, and `decimals`. Comparisons require the same chain,
  asset, and decimal scale.
- No function converts between currencies or assets. A missing exchange rate
  means "not comparable", not zero.
- `perCallLimit <= totalLimit` is checked after exact parsing by
  `assertBudgetLimits`. JSON Schema enforces the shape but cannot perform this
  numeric comparison.

## Routing cost

`summarizeRoutingCost` distinguishes four states:

- `explicit_zero`: the supplied source explicitly states zero cost.
- `amount`: a separate cost amount is supplied.
- `not_stated`: the source says nothing; this remains potentially nonzero.
- `unknown`: the source cannot be interpreted; this remains potentially
  nonzero.

A routing amount is never silently added to the service price. A report can
show both values separately and leave any total comparison indeterminate until
the approved terms and source semantics explain how they relate.

## Time

TTL is an integer number of seconds. Expiry is derived only from an explicit
approval timestamp; the local clock and file timestamps are not used. Comparing
TTL values does not substitute for comparing a service event with the approved
window.
