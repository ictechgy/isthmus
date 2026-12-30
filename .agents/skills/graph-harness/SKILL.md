---
name: graph-harness
description: >-
  Plan, implement and close a change in isthmus or any of its eight producer repositories under the shared
  Lean Harness: pick the Tier, pin the invariant before code, stop patch loops, and verify the CI evidence.
  Use when starting a fix or feature, answering review findings, or preparing a pull request in these repositories.
---

# graph-harness

The rules and thresholds live in `docs/HARNESS.md` of `ictechgy/isthmus`. This skill is the order of work.
It does not authorize pushing, merging, publishing or edits in other repositories.

## 1. Triage before code

1. List the files you expect to touch and take the highest Tier they need: exchange contract, shared vectors or
   harness policy is 2, other code is 1, documents only is 0. `.github/harness.json` has the path globs.
2. Count recent fixes for each product file. Three or more makes this change Tier 2.

   ```bash
   git log --no-merges --since="30 days ago" --format="%s" origin/main -- <file> | grep -Ec '^fix(\(|!|:)'
   ```

3. Write the spec card first. For Tier 2, write `docs/specs/<slug>.md` (80 lines at most) before the code.
   A meaning shared by two or more producers starts in isthmus with the contract and vectors.

## 2. Reproduce, then fix the class

- Reduce the report to the smallest input, command, expected result and actual result.
- Run it on the merge-base and on the head. Only "base passes, head fails" is a regression of this change.
  A failure on both sides is pre-existing: file it separately and keep the scope.
- State the invariant for the whole class of inputs, then add a failing test for it. Include a variant that must
  match and a control that must not.

## 3. Check the valve

Stop and reconsider when closing one counterexample needs more than 40 net production lines, another rescan pass or
a backtracking pattern. Choose one:

- **Root cause (`Out: fix`)**: replace the approach under a Tier 2 spec, with the class tests above.
- **Measured limitation (`Out: limitation`)**: report the case through `dynamic` or `limitations`, with a count, a
  test that it is emitted, and a test that neighbouring supported inputs still work.

Do not drop behavior that already worked, and do not leave an unsupported input silent.

## 4. Review at most twice

- R1 reads the whole diff. Several models on the same snapshot are one round.
- Ask reviewers for runnable counterexamples with an authority, not for approval. Reproduce each one as in step 2.
- R2 reads only the fixes and the invariants they touch. With no production change, skip it.
- Record `Review-Round: 1` or `Review-Round: 2` in the PR body. If a regression remains after R2, stop: revert,
  narrow the scope, or record a measured limitation, and hand the choice to the owner.

## 5. Verify the evidence

1. Commit, then run the harness locally from a checkout of isthmus at the pinned SHA:

   ```bash
   node <isthmus>/scripts/graph-harness.mjs --base origin/main --head HEAD --pr-body-file <body.md>
   ```

2. Run the repository's own verification. The harness does not run language tests.
3. After pushing, open the `graph-harness` job. Check that `headSha` in `evidence.json` is the final commit and the
   verdict is `PASS`. A later commit or an edited card needs a new run.
4. Report what ran, what failed and what was skipped. Never commit `evidence.json`.
