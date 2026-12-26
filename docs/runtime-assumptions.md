# Runtime assumptions to verify

These items are deliberately unresolved. None is a confirmed runtime
capability or an activity-rule determination.

| ID | Assumption still to verify | Stop path if unresolved |
| --- | --- | --- |
| A-01 | The organizer's current activity window, timezone, valid-day definition, whitelist, and GitHub binding rules. | Do not record or claim a contribution day. Keep implementation evidence local until the human confirms it. |
| A-02 | A public repository and remote destination for this worktree. | Do not push. Prepare reviewable local changes only. |
| A-03 | Node.js 22 behavior. D9 adds a Node 22 CI workflow and Node 22 constraints, but local D9 verification ran on the locally installed Node `v24.19.0`. | Keep `engines` constrained; only claim Node 22 verification after the CI workflow actually runs successfully on Node 22. |
| A-04 | Current Kite documentation content. `sources.lock.json` records the 2026-12-16 planning snapshot without refetching it. | Do not describe fields as current or stable beyond the recorded snapshot. |
| A-05 | Whether the target `kpass` and Skills versions enforce endpoint scope, budget caps, TTL, or other draft fields. | Keep endpoint scope at `unknown_for_version`; do not assert enforcement. |
| A-06 | Whether separate-session and Allowance behavior match the reviewed Skills revision or the CLI reference. | Analyze only user-provided state and versioned evidence; do not infer the selected payment source. |
| A-07 | Whether an official post-approval terms export exists and how it is shaped. | Use neutral KASP schemas. D7 labels the record classes, but a missing official baseline remains `indeterminate` and a transcription remains a `user_claim`; no real CLI/Skills export shape is verified. |
| A-08 | Whether an activity export can provide complete, stable pagination metadata. | Treat each import as a bounded subset. Do not claim completeness, authenticity, or settlement finality. |
| A-09 | The exact shape of any future external adapter input. D1 uses only neutral `kasp.*.v1` documents. | Reject the sample as unsupported until a versioned adapter and public evidence are added. |

The D1 schema does not encode a Passport capability promise. Any `enforced`
classification in later reports requires target-version evidence and remains
separate from KASP's local checks.
