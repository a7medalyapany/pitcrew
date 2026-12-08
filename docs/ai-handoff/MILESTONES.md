# Pitcrew — Milestone Register

This document summarizes milestone status. The execution roadmap remains authoritative.

## M0 — Foundation

Completed.

Repository structure, schemas, adapter contracts, and CI foundation.

## M1 — Universal workflow

Completed.

Universal workflow documents, profiles, template catalog, renderer, and validation.

## M2 — Core installation engine

Completed.

Inspection, detection, planning, preview, approvals, manifest/baseline, transaction support, and init orchestration.

## M3 — Adapter integrations

Completed.

- M3.1 Generic.
- M3.2 Codex.
- M3.3 OpenCode.
- M3.4 Claude Code.
- M3.5 Compatibility and collision testing.

## M4.0 — Lifecycle foundation

Completed.

Installation-state discovery, shared path policy, bounded safe file reader, and lifecycle foundation.

## M4.1 — Read-only check

Completed.

`pitcrew check`

Must remain read-only.

## M4.2 — Safe update engine

Completed. M4.2 is decomposed as follows:

- **M4.2.1 — Update contracts and incoming-only planning:** complete; deterministic plan identity, incoming-only asset representation, and protected-file classification. Read-only.
- **M4.2.2 — Valid-journal scope inspection:** complete; expose validated scope for valid journals and classify destination overlap. Read-only.
- **M4.2.3a — Shared mutation-lock primitive:** complete; exclusive acquisition and ownership-checked release, with stale/invalid locks failing closed and no auto-steal.
- **M4.2.3b — Journal-gated mutation wiring and update execution:** complete under the owner-approved ambiguous-journal policy; transaction coordination, update execution, focused acceptance tests, broader verification, and independent reviews are complete. See `docs/implementation-log.md` for observed evidence and limitations.

For valid journals, use validated roots and destinations with the approved
same-root overlap policy. An unresolved unreadable, invalid, incomplete, or
authoritatively referenced missing journal blocks all mutations in its affected
canonical installation root; a missing journal without such a reference is not
by itself unresolved. Preserve evidence, do not automatically recover, and do
not block unrelated roots. See `docs/ai-handoff/DECISIONS.md` for the full
approved policy and `docs/implementation-log.md` for evidence.

M4.2 delivers read-only update inspection/planning and exact approved execution
through the shared transaction layer, including baseline/manifest
synchronization, incoming-only assets, mutation locking, and unresolved-journal
gating under the owner-approved policy. Local modifications are preserved by
default. Automatic three-way merge and recovery remain out of scope.

## M4.3 — Interactive update workflow

Completed. `pitcrew update` loads the installed project configuration safely,
renders the current bundled template for the installed profile/adapters, and
prepares a read-only update plan. Interactive terminals can choose to keep,
replace with upstream, or skip both-changed managed files and approve each
write destination individually. Non-interactive execution requires exact
repeated `--approve <path>` options. `--force` selects upstream content only
for eligible both-changed managed files and still requires every exact path
approval. Locally changed files are preserved by default; manual-review items
are skipped and reported. No automatic merge behavior was added.

Verification for this implementation: typecheck passed; focused CLI/update and
executor tests passed (3 files / 25 tests); full suite passed with the threads
pool (47 files / 413 tests); build passed; `git diff --check` and fixture check
passed. The default fork-pool full-suite attempt encountered worker failures;
the manifest storage suite passed directly and the full suite passed with
`--pool=threads`.

## M4.4 — Safe uninstall

Pending.

Must preserve modified and unmanaged files.

Must validate ownership before deletion.

Must support conservative rollback/recovery behavior.

Do not infer exact uninstall behavior without reading the original specification and roadmap.

## M4.5 — Lifecycle E2E tests

Pending.

Test lifecycle behavior across installation, check, update, and uninstall.

Cover normal operation, modified files, malformed state, failed transactions, and recovery.

## Milestone completion rules

A milestone is complete only when:

- Scope is implemented.
- Acceptance criteria are met.
- Relevant tests pass.
- Full verification is performed where appropriate.
- Documentation is updated.
- Security limitations are recorded.
- The roadmap is updated with truthful status.

Do not mark a milestone complete merely because its first implementation slice exists.
