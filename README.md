# KASP

KASP is an offline reviewer for Kite agent payment proposals and a bounded
reconciler for user-provided payment evidence. It is not an official Kite
product, a payment client, or a settlement verifier.

## Status

This repository contains the D1 project skeleton and incremental offline work
through D8. The deterministic `review` and `reconcile` CLI commands are not
implemented yet. The v1 schemas, synthetic fixtures, and contract tests in this
repository prove only KASP's own structure and validation behavior. They do
not prove Passport or CLI runtime behavior.

The project is intentionally offline:

- It does not call Passport, `kpass`, `ksearch`, RPCs, or arbitrary URLs.
- It does not read `.env`, Passport sessions, keys, tokens, or account data.
- It does not generate shell commands, approve payments, or spend funds.
- It does not call a language model.

## Requirements

- Node.js 22 (`>=22 <23`)
- npm

## Development

Install dependencies from the package lock, then run the local checks:

```sh
npm ci
npm run check
```

`npm run validate:fixtures` validates every synthetic fixture listed in
`fixtures/v1/manifest.json` against `schemas/v1/kasp.schema.json`.

`review` and `reconcile` intentionally exit with code 2 in this skeleton.
Unsupported input versions are not downgraded or "best-effort" parsed.

D2 supplies the exact money, TTL, and routing-cost primitives in
`src/money.ts`; see `docs/money-model.md` for the comparison boundaries.

D5 supplies a conservative, versioned import layer and a neutral JSON output
model in `src/io/`; see `docs/import-contract.md`. It is not a verified CLI
adapter and does not wire a new command into the CLI.

D6 supplies the deterministic offline projection of
`reviewPolicyAndDraft` into schema-valid `kasp.review.v1` JSON and
whitelist Markdown in `src/review/`; see `docs/review-output.md`. The JSON and
Markdown serializers share one frozen projection object. D6 is an API-only
projection: the `review` CLI command remains unwired, no exit-code contract is
added, and no reconciliation behavior is implemented.

D7 supplies the offline deterministic approval-baseline and claim model in
`src/baseline/`; see `docs/baseline-model.md`. It distinguishes
`official_post_approval`, `user_claim`, and `none`, rejects drafts as
baselines, validates exact target/version/time/money/TTL boundaries, and
exports an API-level exit-code mapping for D8.

D8 supplies the offline activity-coverage and reconciliation API in
`src/reconcile/`; see `docs/reconcile.md`. It consumes the D7 baseline
decision, validates multi-page coverage/pagination and explicit scope/asset
evidence, performs exact per-call and total checks, and emits deterministic
`kasp.reconcile.v1` JSON with exit codes 0/1/2/3. The `review` and `reconcile`
CLI commands remain unwired; no D9 packaging or D10 hardening is included.

## Version fields

The package version, schema revision, locked-source revision, and per-document
input/output versions are declared in `VERSION.json`. Runtime version constants
in `src/version.ts` are checked against that file by contract tests.

Document `schemaVersion` values are exact. An unsupported version must be
rejected rather than guessed or upgraded in place.

## Trust boundary

A parsed policy is not automatically a trusted policy. The policy schema
records whether the file was supplied outside KASP and whether a read-only
copy with a content digest is available. KASP can check internal structure and
digest self-consistency only; it cannot prove user identity or that another
process did not alter the file. Missing trusted-copy evidence must downgrade
the applicable conclusions.

Activity pages are user-provided subsets, not complete ledgers. Reports must
state their baseline, covered fields, and limitations. KASP does not verify
authenticity, delivery, or on-chain finality.

## Source and assumption baseline

`sources.lock.json` records the public sources and the one review revision
known from the coordination plan. The review date is a planning snapshot, not
a claim that the pages were fetched during D1. Items that require runtime or
organizer verification are listed in `docs/runtime-assumptions.md`.
