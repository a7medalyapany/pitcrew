# Pitcrew — Current Project State

Snapshot date: 2026-12-08

## Current session update

- PR #1 was merged at `6bfa85f`; its implementation commit `3d9c09f` passed GitHub CI on Linux, macOS, and Windows with Node 22, 24, and 26.
- Follow-up documentation PR #2 is open from `m4.2.3a-mutation-lock`; its CI matrix also passed on Linux, macOS, and Windows with Node 22, 24, and 26.
- The owner approved the ambiguous-journal policy in `DECISIONS.md`.
- M4.2.3b is complete after focused acceptance tests, broader local verification, and independent architecture/security/test reviews.
- M4.3 `pitcrew update` is implemented and locally verified; see the M4.3 record below and `docs/implementation-log.md`.

## Repository baseline

Repository:

`https://github.com/a7medalyapany/pitcrew`

Branch:

`master`

Latest confirmed commit:

`f6bcbe9`

Commit message:

`docs: correct M4 update lifecycle scope`

The owner reported:

- Commit pushed successfully.
- CI tests passed.

Do not assume the local working tree is clean. Verify it.

## Completed milestones

### M0 — Foundation

Repository foundation, schemas, adapter contracts, and CI matrix.

### M1 — Universal workflow

Universal workflow documentation, profiles, template index, renderer, and validation.

### M2 — Core installation engine

Inspection, detection, planning, preview, approvals, transactions, manifest/baseline, and init orchestration.

### M3 — Adapters

- M3.1 Generic.
- M3.2 Codex.
- M3.3 OpenCode.
- M3.4 Claude Code.
- M3.5 Adapter compatibility and collision tests.

### M4.0 — Lifecycle foundation

Installation-state discovery, shared path policy, bounded exact-file reader, and lifecycle foundation.

### M4.1 — Check

Read-only `pitcrew check`.

It must not mutate files, repair state, execute scripts, or access the network.

## Current lifecycle roadmap

| Milestone | Scope                       | Status      |
| --------- | --------------------------- | ----------- |
| M4.1      | Read-only check             | Complete    |
| M4.2      | Safe update engine          | Complete    |
| M4.3      | Interactive update workflow | Complete    |
| M4.4      | Safe uninstall              | Pending     |
| M4.5      | Lifecycle E2E tests         | Pending     |

## M4.2 existing foundation

The following files are documented as existing. Verify them in the actual checkout:

- `src/installation/update/types.ts`
- `src/installation/update/classify-update.ts`
- `src/installation/update/inspect-update.ts`
- `src/installation/update/plan-update.ts`
- `src/installation/update/index.ts`

Existing functionality includes:

- Inspecting managed installation destinations.
- Classifying upstream and local changes.
- Building read-only update plans.
- Protecting user-controlled/shared entrypoints.
- Handling missing, invalid, or unsafe baseline states.
- Incoming assets absent from the manifest are now inspected and represented as either approval-required managed add candidates, protected files, uninspectable paths, or conflicts.
- Plan and operation identities bind ordered decisions, choices, preconditions, and incoming source/content identity.
- Transaction inspection reports unresolved journals, but no update-mutation blocking integration is implemented yet.

This is not the complete update engine.

## M4.2 remaining work

- Safe execution of approved update plans.
- Immediate precondition revalidation.
- Transactional destination writes.
- Backup and rollback.
- Detect/report unresolved transactions and block conflicting mutations within the affected installation; preserve evidence and do not automatically resume, complete, or roll back.
- Baseline synchronization.
- Adding new upstream assets as previewed and explicitly approved managed operations; preserve and report any existing unmanaged destination conflict.
- Synchronize manifest/baseline only after successful transaction.
- Detect/report unresolved transactions and block conflicting mutations within the affected installation; do not auto-resume, complete, or roll back.
- Tests for stale state, failed writes, rollback, and consistency.

Valid journals identify a canonical target root and operation destinations, which
can support destination-scoped conflict detection. Missing, unreadable, or invalid
journals may not safely identify affected paths. The owner-approved policy is to
block every mutation in the affected canonical installation root when an
unresolved journal is unreadable, invalid, incomplete, or missing despite an
authoritative reference. A missing journal without such a reference is not by
itself an unresolved transaction. Do not trust malformed journal fields to
establish root scope, block unrelated roots, or automatically recover or alter
ambiguous journal state. See `DECISIONS.md` for the complete decision.

### Read-only M4.2 audit — 2026-12-06

- Update inspection/planning exists; inspection omits incoming assets absent from the manifest, and no update executor exists.
- The existing transaction executor accepts only `InstallPlan`; it has no shared mutation lock or unresolved-journal gate. Install manifest/baseline preparation cannot directly construct update metadata transactions.
- Transaction inspection validates journals but does not return validated destination scope to callers.
- Independent architect, security, and test reviewers agree that only mutation coordination/execution is blocked until behavior for missing, unreadable, invalid, and incomplete journals is resolved. Do not invent a block scope.
- Security reviewer also observed that initial journal publication is outside the transaction executor's rollback `try` block; address and test this within transaction implementation.
- Skill creation and validation completed at `.agents/skills/pitcrew-autonomous-engineering/SKILL.md`; `quick_validate.py` and `git diff --check` passed. No Pitcrew tests were run because no runtime code changed.
- M4.2.1 (contracts, plan identity, incoming-only planning, protected-file classification) is complete and independent of journal mutation behavior.
- M4.2.2 (validated valid-journal scope and pure overlap classification) is complete and remains read-only.
- M4.2.3a (standalone shared mutation-lock primitive with fail-closed stale/invalid behavior) is complete; it does not select journal behavior and is not wired into mutation paths.
- At the 2026-12-06 audit checkpoint, M4.2.3b was ready under the owner-approved ambiguous-journal policy and had not started; implementation began on 2026-12-08.

### M4.2.1 completion — 2026-12-06

- Status: complete. The changed implementation and test files are listed in `docs/implementation-log.md` under the M4.2.1 completion record.
- Focused update tests: 3 files / 60 tests passed.
- Full suite: 43 files / 380 tests passed.
- Typecheck, build, `git diff --check`, and fixture diff check passed.
- Independent architect, security, and test reviews reported no blocking findings. Deferred hardening: direct tests for scan/cache invalidation limits, aggregate installed-state read budget, and planner consistency validation for caller-constructed inspection values. The executor must bind exact approvals to plan identity.
- Current working tree has modified README/roadmap/log and M4.2.1 implementation/tests plus pre-existing untracked `.agents/`, `.codex/`, `.pitcrew-patch-backups/`, `AGENTS.md`, and `docs/ai-handoff/`. All preserved. Nothing staged or committed. Fixture unchanged; backup directory untouched.
- M4.2.2 is complete. It exposes frozen canonical scope only for fully valid journals and classifies bounded destination overlap without policy. Focused transaction/check/CLI tests passed 35/35; full suite passed 383/383; typecheck, build, diff check, and fixture check passed. Independent architect, security, and test reviewers found no blocking issues. The pure comparator requires callers to supply canonical roots and cannot identify symlink aliases; existing TOCTOU limits remain.

Automatic three-way merging is explicitly excluded.

### M4.2.3a completion — 2026-12-06

- The transaction-layer lock primitive is complete but remains unwired to mutators. Existing/stale/malformed locks fail closed; no auto-steal is implemented.
- Focused lock tests: 1 file / 9 tests passed. Full suite: 44 files / 392 tests passed. Typecheck and build passed.
- Independent architect, security, and test reviewers found no blocking findings. POSIX group/other-writable metadata is rejected without changing permissions.
- The final path check followed by unlink has a documented, unavoidable portable Node TOCTOU window. Lock-release behavior after a committed transaction remains for M4.2.3b.
- At the 2026-12-06 checkpoint, M4.2.3b was the next ready milestone. Its ambiguous-journal policy is approved and recorded in `DECISIONS.md`; implementation began on 2026-12-08.

## Current M4.2.3b progress

M4.2.3b is complete. The standalone lock is wired into install and update transactions. Valid unresolved journals are checked for destination overlap, while ambiguous journal metadata blocks the affected root. The update executor builds transactional destination, baseline, and manifest writes from an approved `UpdatePlan`, including missing parent directories for approved incoming assets. Do not begin automatic recovery or modify ambiguous existing journal evidence.

Inspect:

- Update planner and classification.
- Existing transaction executor.
- Transaction journal.
- Manifest and baseline storage.
- Path policy.
- Safe file reader.
- Check command.
- Relevant tests.

M4.2.3b verification: focused transaction/update acceptance tests, the full suite, typecheck, build, diff check, fixture check, and independent architecture/security/test reviews passed. Hosted CI passed all 9 Linux/macOS/Windows and Node 22/24/26 jobs for commit `e63d8e3` (run `48130053817`). The approved ambiguous-journal policy is enforced at the transaction boundary. The portable path check-to-unlink TOCTOU limitation remains documented.

## M4.3 completion

The `pitcrew update [target]` command prepares a read-only preview using the
installed profile, adapters, and safely validated project configuration. It
supports interactive keep/replace/skip choices for both-changed managed files
and asks for approval at each exact write destination. Non-interactive use
requires repeated `--approve <path>` options. `--force` selects upstream
content only for eligible both-changed managed files and does not bypass those
approvals. Review-only items are skipped and reported. The command delegates
execution to the established update transaction layer.

Verification observed in this working tree: focused update/CLI/executor tests
passed (3 files / 25 tests); typecheck, build, diff check, and fixture check
passed. The complete suite passed using the threads pool (47 files / 413
tests). The default fork pool showed worker errors in two attempts; the
manifest storage suite passed when run directly. Hosted CI has not been run for
these uncommitted changes.

### Owner-approved policy update — 2026-12-06

The owner approved the ambiguous-journal policy now recorded in `DECISIONS.md`. This supersedes the earlier audit's unresolved status. The next ready milestone is M4.2.3b; this update records the decision and does not implement that milestone.
