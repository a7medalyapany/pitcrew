# Pitcrew — Approved Decisions

This document records durable product and architecture decisions.

## Update behavior

### No automatic three-way merge

Approved December 4, 2026.

The initial release will not include an automatic three-way merge engine.

There must be:

- No automatic merge markers.
- No synthesized merge contents.
- No automatic semantic merge of user modifications.

Local modifications are preserved by default.

When upstream and local content conflict, the user must make an explicit decision.

Intentional replacement uses the agreed explicit `--force` path.

`--force` selects an intentional replacement decision only. It never bypasses
ownership validation, path containment, symlink protections, explicit
destination approvals, backups, transaction protections, or protection of
unrelated unmanaged files.

The exact CLI interaction and flag semantics must be verified against the original decision and existing code before implementation.

`--force` must never bypass:

- Path containment.
- Ownership validation.
- Symlink checks.
- Approval requirements.
- Transaction safety.
- Backup requirements.
- Corrupt-state protections.
- Unmanaged-file protection.

### Safe update additions and interrupted transactions

Approved December 6, 2026.

- An update may propose a newly introduced upstream asset as a new managed
  operation when its destination is absent. It must appear in the preview and
  require explicit approval.
- If that destination already exists as unmanaged content, report a conflict
  and preserve it. Never overwrite it automatically.
- Synchronize manifest and baseline records only after successful transactional
  execution. Apply existing ownership, containment, symlink, path-validation,
  backup, and transaction protections to new assets.
- Detect and report unresolved transactions, preserve journals and recovery
  evidence, and block conflicting mutations within the affected Pitcrew
  installation. Do not automatically resume, complete, or roll back a
  transaction. A dedicated recovery operation is outside M4.2 and requires
  separate design and approval.
- For a valid journal, its canonical `targetRoot` and validated operation
  destinations provide evidence for scoping conflicts to the same installation
  and overlapping destinations. Missing, unreadable, or invalid journal data
  may not identify affected paths safely. The exact behavior for ambiguous
  journals is superseded by the owner-approved clarification below.

### Ambiguous transaction journals

Approved by the owner on December 6, 2026.

- A valid journal continues to use its validated canonical `targetRoot` and
  validated operation destinations for the approved same-root destination
  overlap policy.
- If an unresolved journal associated with an installation root is missing
  despite an authoritative reference, unreadable, invalid, or incomplete,
  block **all mutations within that canonical installation root**. The
  incomplete record cannot prove that a proposed destination is disjoint from
  the interrupted operation.
- Determine the affected root from the canonical installation/metadata
  location, not untrusted fields in an invalid journal. Do not extend the block
  to unrelated installation roots. If the requested operation's own root or
  journal metadata location cannot be safely established, fail that operation
  without mutating files; do not guess a broader scope.
- A journal file's absence alone is not evidence of an unresolved transaction.
  Treat it as missing only when an authoritative transaction reference
  identifies the expected journal.
- Preserve ambiguous journal files and recovery evidence. Never automatically
  repair, resume, complete, roll back, rewrite, or delete an ambiguous
  transaction. Dedicated recovery remains outside M4.2 and requires separate
  design and approval.

### User-owned content

Never silently overwrite or delete user-owned content.

Shared entrypoints and existing user configuration must be preserved.

Manual integration is preferred over automatic content merging.

## Adapter decisions

Canonical assets are authored once.

Adapters own deterministic destination mappings.

Mappings currently documented:

| Adapter     | Skill destination   |
| ----------- | ------------------- |
| Claude Code | `.claude/skills/`   |
| Codex       | `.agents/skills/`   |
| OpenCode    | `.opencode/skills/` |

Generic uses `AI_WORKFLOW.md` as a manual-discovery fallback.

Do not duplicate canonical content into adapter-specific source copies.

## Hooks, permissions, MCP

Hooks, permission changes, and MCP configuration are outside default installation.

Future support requires:

- Separate opt-in design.
- Explicit security disclosure.
- User approval.
- Dedicated testing.

## Templates

No `nextjs-payload` template is approved.

No project-specific fixture assets are approved for universal distribution.

No universal skill content is currently approved or bundled.

## Architecture

Adapters are declarative.

They do not:

- Mutate project files.
- Execute commands.
- Access the network.
- Invoke target AI tools.

Planning and preview are read-only.

The transaction layer is the only layer allowed to apply approved filesystem operations.

## Deferred architecture

A general destination-variant schema is deferred.

The template index remains the canonical source/profile/ownership catalog.

Deterministic destination mappings remain in concrete adapters until actual requirements justify a generalized schema.

See:

`docs/decisions/ADR-0001-adapter-specific-asset-destinations.md`
