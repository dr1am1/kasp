# Synthetic CLI end-to-end samples

These files are **synthetic** KASP-neutral CLI request samples. They contain no
real accounts, transactions, services, credentials, or Kite/PASSPORT data.
The target version `synthetic-kite-2026-12` and all identifiers are invented.

- `review-input.json` is a `kasp.cli-review.v1` request containing a synthetic
  policy and unapproved draft. It reproduces the D6 synthetic review golden
  report when run with `kasp review --format json` or `--format markdown`.
- `reconcile-input.json` is a `kasp.cli-reconcile.v1` request containing a
  synthetic `user_claim` baseline, two synthetic activity pages, and explicit
  synthetic scope evidence.
- `reconcile-report.json` is the deterministic expected `kasp.reconcile.v1`
  output for `reconcile-input.json` (exit code 0).

The samples demonstrate KASP's own offline input/output contract. They are not
real `kpass`/Skills exports and do not establish runtime compatibility.
