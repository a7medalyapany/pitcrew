---
name: pitcrew-autonomous-engineering
description: Continue Pitcrew's approved engineering roadmap one dependency-ready milestone at a time, from state reconciliation through implementation, verification, review, and handoff.
---

# Pitcrew autonomous engineering

Use this skill when the owner asks to carry Pitcrew through its remaining approved roadmap without milestone-by-milestone approval.

## Authority and boundaries

- Read `AGENTS.md`, `docs/ai-handoff/SOURCE_OF_TRUTH.md`, the current handoff state and decisions, the roadmap, implementation log, relevant ADRs, and actual source/tests before selecting work.
- Follow current approved decisions and roadmap scope. Historical specifications do not override later decisions. Code and tests establish implementation facts, not product intent.
- Preserve existing user changes. Never stage, commit, push, or change branches unless the owner explicitly authorizes it. Never touch `fixtures/landing-main/` or modify `.pitcrew-patch-backups/`.
- Make ordinary engineering choices inside approved scope. Stop only when a missing owner-level decision, unresolved safety policy, unavailable dependency, or unresolvable verification failure blocks safe progress.
- Do not weaken security guarantees to get past a blocker. Record the exact unresolved decision and work that remains.
- Scope a blocker to the smallest affected feature or milestone. Before pausing the loop, identify independent milestones and continue any whose dependencies and approved requirements are satisfied. Stop the whole loop only when no safe independent work remains, an owner decision affects all remaining work, or a genuine project-wide blocker exists.

## Roadmap loop

1. Inspect Git status and recent history; reconcile documented milestone status with the checked-out implementation and tests.
2. Select exactly the earliest incomplete milestone whose dependencies are complete and whose requirements are approved. Do not work on later milestones in parallel.
3. Inspect its call paths, types, schemas, tests, and existing reusable boundaries. Define scope, invariants, failure behavior, acceptance criteria, security risks, and verification before editing.
4. Implement only that milestone. Keep planning and preview read-only, approval exact, and filesystem mutation in the established transaction boundary.
5. Add meaningful success, negative, stale-state, and failure/rollback tests appropriate to the behavior. Never claim a check passed without running it and observing the result.
6. Run focused tests, related tests, full tests when appropriate, typecheck, build, and relevant repository checks. Investigate and resolve blocking failures before continuing.
7. Have the available architect, security, and test reviewers independently inspect the actual diff and evidence. Reviewers are read-only. Resolve blocking findings; document justified deferrals and disagreements.
8. Inspect the complete diff and confirm protected fixtures and backup paths were untouched. Update the roadmap, implementation log, and handoff state with exact changed files, observed verification, review findings, limitations, working-tree state, and next ready milestone.
9. Report the milestone concisely, then start a fresh loop for the next ready milestone without asking for routine approval.

## Pitcrew lifecycle invariants

- Keep `UpdatePlan` separate from `InstallPlan`; no automatic three-way merge or synthesized conflict content.
- Preserve local changes by default. New incoming assets require preview and exact approval; existing unmanaged destinations remain untouched.
- Per-file baselines classify updates; global `templateVersion` advances only after successful transaction. An all-skipped/all-preserved resolved update may use a metadata-only transaction.
- Revalidate paths, ownership, destination identity/state, and baseline immediately before mutation. Reuse the transaction layer for writes, backups, journal, and rollback.
- Mutation coordination covers install, update, and future uninstall. Never auto-steal stale or invalid locks, or automatically resume, complete, or roll back unresolved transactions.
- For valid journals, use the validated canonical target root and destinations with the approved overlap policy. An unresolved unreadable, invalid, incomplete, or authoritatively referenced missing journal blocks all mutations in its affected canonical installation root. A missing journal without an authoritative reference does not alone indicate an unresolved transaction. Preserve the evidence; never automatically repair, resume, complete, roll back, rewrite, or delete ambiguous journal state. Do not block unrelated roots or infer scope from malformed journal fields.
- Lock-release failure after commit must not trigger rollback. Preserve documented Node.js parent-path TOCTOU limitations.

When work is blocked, leave a resumable handoff with completed work, observed checks, remaining scope, the exact blocker, and the next safe step. Do not mark a milestone complete without its acceptance evidence.
