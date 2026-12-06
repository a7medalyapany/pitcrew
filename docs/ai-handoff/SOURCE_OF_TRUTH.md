# Pitcrew — Source of Truth

## GitHub

Repository:

https://github.com/a7medalyapany/pitcrew

Branch:

`master`

Latest confirmed baseline:

`f6bcbe9`

## Authoritative files

| File                                                             | Responsibility                                      |
| ---------------------------------------------------------------- | --------------------------------------------------- |
| `README.md`                                                      | Product overview                                    |
| `docs/execution-roadmap.md`                                      | Milestone scope and status                          |
| `docs/implementation-log.md`                                     | Chronological implementation history               |
| `docs/ai-handoff/DECISIONS.md`                                   | Explicit owner-approved product and safety decisions |
| `docs/decisions/ADR-0001-adapter-specific-asset-destinations.md` | Adapter-specific asset destination decision         |
| Original build-ready specification                               | Historical baseline; reconcile against later decisions |

## Authority and reconciliation

Use this precedence when sources conflict:

1. Explicit later user-approved product decisions.
2. Accepted newer ADRs and documented decisions.
3. Current roadmap and implementation log.
4. Actual source code and tests to establish implementation facts, not intended requirements.
5. Historical product/build specifications.
6. Agent assumptions.

The build specification is a historical baseline. Reconcile it against later
decisions and roadmap updates; do not let it override them. Documentation records
intent, not implementation. Code establishes behavior, not product intent. Search
available repository history and record unresolved conflicts rather than silently
choosing a behavior.

## Evidence categories

Use these terms accurately:

**Observed:** Directly inspected command or tool output.

**User-reported:** The owner supplied the result or explicitly reported it.

**Documented:** Recorded in project documentation but not independently re-executed.

**Unverified:** Requires further inspection or testing.

## Latest known status

The owner reported that commit `f6bcbe9` was pushed and all CI tests passed.

Do not represent that as independently verified unless you inspect the corresponding CI run.

## Current session update — 2026-12-06

- PR #1 was merged at `6bfa85f`; its Linux, macOS, and Windows CI matrix passed on Node 22, 24, and 26.
- Follow-up documentation PR #2 is open from `m4.2.3a-mutation-lock`; its Linux, macOS, and Windows CI matrix passed on Node 22, 24, and 26.
- The owner approved the ambiguous-journal policy recorded in `DECISIONS.md`. M4.2.3b is ready; no implementation has started.
