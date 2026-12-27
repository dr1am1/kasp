# KASP

KASP is an offline reviewer for Kite agent payment proposals and a bounded
reconciler for user-provided payment evidence. It is not an official Kite
product, a payment client, or a settlement verifier.

## Status

This repository contains the D1 project skeleton and incremental offline work
through D10. The deterministic offline CLI commands `validate-fixtures`,
`review`, and `reconcile` are wired. The v1 schemas, synthetic fixtures,
contract tests, and CLI integration tests in this repository prove only KASP's
own structure and validation behavior. They do not prove Passport or real
`kpass`/Skills runtime behavior.

The project is intentionally offline:

- It does not call Passport, `kpass`, `ksearch`, RPCs, or arbitrary URLs.
- It does not read `.env`, Passport sessions, keys, tokens, or account data.
- It does not generate shell commands, approve payments, or spend funds.
- It does not call a language model.

## Requirements

- Node.js 22 (`>=22 <23`)
- npm

## Offline CLI

```sh
kasp validate-fixtures
kasp review --input <file> [--format json|markdown]
kasp reconcile --input <file> [--format json]
kasp --help
```

`review` reads a strict `kasp.cli-review.v1` request and emits the
schema-valid `kasp.review.v1` report as JSON or whitelist Markdown.
`reconcile` reads a strict `kasp.cli-reconcile.v1` request (baseline or claim,
explicit scope evidence, and one or more activity pages) and emits the
schema-valid `kasp.reconcile.v1` report. Both require an explicit UTC `asOf`
and exact `expectedTargetVersion` in the request; neither reads the clock,
environment, credentials, network, or subprocess state.

Requests are exact: draft adapter versions are locked to the D5 neutral
profile (`adapterVersion` `0.1.0`, `sourceDocumentVersion` `kasp.draft.v1`) in
both `review` and `reconcile`; policy/trust/payment-source evidence timestamps
are validated against the explicit `asOf` (future or expired evidence cannot
pass or create a conflict, and `userConfirmed: false` is not trusted); and
every embedded document must have exactly the request's `dataOrigin`
(`derived` cannot hide a synthetic label or allow synthetic/non-synthetic
mixing).

Inputs are explicit local files only. URL-shaped paths and network/UNC paths
are rejected; paths or URLs inside JSON are treated as untrusted data and are
never dereferenced. Errors are deterministic stderr objects containing only
fixed issue codes, safe field paths, and numeric length/limit summaries; raw
payload text, unknown key names, and filesystem paths are not echoed.

Review exit codes are `0` (no local conflict in covered fields under trusted
evidence), `1` (hard local conflict), `2` (unsupported CLI/input), and `3`
(indeterminate or unverified). Reconcile exit codes are the D8 conclusion
codes: `0` no discrepancy in covered fields, `1` discrepancy, `2` unsupported
input, `3` indeterminate. None of these is an approval, payment authorization,
or account-wide compliance verdict. See [docs/cli.md](./docs/cli.md) for the
exact request envelopes, bounds, privacy rules, synthetic demo, pack smoke
test, and CI details.

## Synthetic end-to-end demo

`fixtures/cli/v1/` contains clearly labelled synthetic review and two-page
reconcile samples and the expected reconcile golden output. Run:

```sh
npm run demo
```

The demo runs the built CLI twice per case in a clean environment, checks
byte-for-byte determinism, schema validity, and expected exit codes, and writes
generated outputs under the gitignored `reports/` directory. All sample
identifiers, targets, providers, and records are invented; no real accounts,
transactions, credentials, or external Kite services are involved.

## Development

Install dependencies from the package lock, then run the local checks:

```sh
npm ci
npm run check
```

Additional verification:

```sh
npm run demo
npm run smoke:pack
```

`npm run validate:fixtures` validates every synthetic fixture listed in
`fixtures/v1/manifest.json` against `schemas/v1/kasp.schema.json`.
`npm run smoke:pack` packs the tarball, installs it offline into a clean
temporary directory outside the repository, and verifies the installed
`bin.kasp` target for schema/fixtures, `review` JSON/Markdown, `reconcile` JSON,
deterministic output, exit codes, no network/subprocess access, and no consumer
writes. It starts from an isolated empty temporary npm cache, explicitly warms
metadata/tarballs in a preparation phase, then performs the tarball install
with `--offline` before the network/subprocess-denied runtime phase; no
developer cache is used. The Node 22 CI workflow is
`.github/workflows/ci.yml` and uses a cold runner cache path; real CI results
are only claimed when that workflow runs.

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
projection; D9 wires it to the `review` CLI and supplies the review exit-code
mapping.

D7 supplies the offline deterministic approval-baseline and claim model in
`src/baseline/`; see `docs/baseline-model.md`. It distinguishes
`official_post_approval`, `user_claim`, and `none`, rejects drafts as
baselines, validates exact target/version/time/money/TTL boundaries, and
exports an API-level exit-code mapping for D8.

D8 supplies the offline activity-coverage and reconciliation API in
`src/reconcile/`; see `docs/reconcile.md`. It consumes the D7 baseline
decision, validates multi-page coverage/pagination and explicit scope/asset
evidence, performs exact per-call and total checks, and emits deterministic
`kasp.reconcile.v1` JSON with exit codes 0/1/2/3. D9 wires this JSON to the
`reconcile` CLI; reconcile Markdown remains unimplemented.

D9 wires the offline CLI, adds strict `kasp.cli-review.v1` and
`kasp.cli-reconcile.v1` request validation on top of the D5 parser, provides
synthetic end-to-end samples and a reproducible demo, adds CLI integration
tests, an offline tarball install smoke check, and a Node 22 CI workflow. See
`docs/cli.md`. D10 adds cross-page metamorphic reconciliation tests, stable
semantic page references, and a regression for identical failed duplicates.
There is still no real adapter, network/account integration, or package
publication.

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
