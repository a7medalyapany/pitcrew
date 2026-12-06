import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { planUpdate } from "../../../src/installation/update/index.js";
import type { UpdateInspection } from "../../../src/installation/update/types.js";

const hash = "a".repeat(64);
const incomingContent = "# New instructions\\n";
const incomingHash = createHash("sha256").update(incomingContent, "utf8").digest("hex");

function inspection(): UpdateInspection {
  return {
    targetRoot: "/tmp/project",
    templateId: "standard",
    currentTemplateVersion: "1.0.0",
    incomingTemplateVersion: "1.1.0",
    summary: {
      "incoming-only": 0,
      "destination-conflict": 0,
      "upstream-only": 1,
      "local-only": 0,
      "both-changed": 0,
      unchanged: 0,
      converged: 0,
      missing: 0,
      "upstream-removed": 0,
      "baseline-unavailable": 0,
      "ownership-protected": 0,
      uninspectable: 0,
    },
    files: [
      {
        destination: "AGENTS.md",
        baselineHash: hash,
        currentHash: hash,
        incomingHash,
        localState: "present",
        baselineState: "verified",
        incomingPresent: true,
        incomingOnly: false,
        incomingOwnership: "managed",
        incomingSourcePath: "core/AGENTS.md",
        decision: {
          destination: "AGENTS.md",
          classification: "upstream-only",
          defaultAction: "update",
          allowedActions: ["update", "skip"],
          reason: "Only upstream changed.",
        },
        incomingContent,
        ownership: "managed",
      },
    ],
  };
}

describe("planUpdate", () => {
  it("creates a write-free plan with upstream content and an existing hash precondition", () => {
    const plan = planUpdate(inspection());
    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0]).toMatchObject({
      destination: "AGENTS.md",
      action: "update",
      content: incomingContent,
      sourcePath: "core/AGENTS.md",
      contentHash: incomingHash,
      expectedExistingHash: hash,
      ownership: "managed",
      approval: "required",
    });
    expect(plan.operations[0]?.id).toMatch(/^[a-f0-9]{64}$/);
    expect(plan.operations[0]?.id).toBe(planUpdate(inspection()).operations[0]?.id);
    expect(plan.planId).toMatch(/^[a-f0-9]{64}$/);
    expect(plan.fromVersion).toBe("1.0.0");
    expect(plan.toVersion).toBe("1.1.0");
    expect(plan.decisions[0]).toMatchObject({
      defaultAction: "update",
      selectedAction: "update",
    });
  });

  it("allows a safe explicit skip", () => {
    const plan = planUpdate(inspection(), { choices: { "AGENTS.md": "skip" } });
    expect(plan.operations).toHaveLength(0);
    expect(plan.skipped).toEqual(["AGENTS.md"]);
  });

  it("plans an absent incoming managed asset as a separately identified add operation", () => {
    const base = inspection();
    const file = base.files[0]!;
    const addInspection: UpdateInspection = {
      ...base,
      files: [{
        ...file,
        destination: "docs/new.md",
        ownership: "unmanaged",
        incomingOnly: true,
        incomingOwnership: "managed",
        localState: "missing",
        currentHash: undefined,
        baselineHash: undefined,
        baselineState: "not-applicable",
        decision: {
          destination: "docs/new.md",
          classification: "incoming-only",
          defaultAction: "add",
          allowedActions: ["add", "skip"],
          reason: "New managed incoming file.",
        },
      }],
    };

    const plan = planUpdate(addInspection);

    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0]).toMatchObject({
      destination: "docs/new.md",
      action: "add",
      content: incomingContent,
      sourcePath: "core/AGENTS.md",
      contentHash: incomingHash,
      ownership: "managed",
      approval: "required",
    });
    expect(plan.decisions[0]?.selectedAction).toBe("add");
    expect(plan.conflicts).toEqual([]);
  });

  it("changes plan identity when an explicit choice changes", () => {
    expect(planUpdate(inspection()).planId).not.toBe(
      planUpdate(inspection(), { choices: { "AGENTS.md": "skip" } }).planId,
    );
  });

  it("keeps plan identity stable across file ordering and binds it to inspected preconditions", () => {
    const base = inspection();
    const second = {
      ...base.files[0]!,
      destination: "docs/second.md",
      decision: {
        ...base.files[0]!.decision,
        destination: "docs/second.md",
      },
    };
    const ordered = { ...base, files: [base.files[0]!, second] };
    const reversed = { ...base, files: [second, base.files[0]!] };
    expect(planUpdate(ordered).planId).toBe(planUpdate(reversed).planId);

    const changedPrecondition = {
      ...base,
      files: [{ ...base.files[0]!, currentHash: "c".repeat(64) }],
    };
    expect(planUpdate(base).planId).not.toBe(planUpdate(changedPrecondition).planId);

    const changedSource = {
      ...base,
      files: [{ ...base.files[0]!, incomingSourcePath: "core/renamed.md" }],
    };
    expect(planUpdate(base).planId).not.toBe(planUpdate(changedSource).planId);
    expect(planUpdate(base).operations[0]?.id).not.toBe(planUpdate(changedSource).operations[0]?.id);

    const changedIncoming = {
      ...base,
      files: [{
        ...base.files[0]!,
        incomingContent: "# Different content\n",
        incomingHash: createHash("sha256").update("# Different content\n", "utf8").digest("hex"),
      }],
    };
    expect(planUpdate(base).planId).not.toBe(planUpdate(changedIncoming).planId);
    expect(planUpdate(base).operations[0]?.id).not.toBe(planUpdate(changedIncoming).operations[0]?.id);

    const changedRecommendation = {
      ...base,
      files: [{
        ...base.files[0]!,
        decision: {
          ...base.files[0]!.decision,
          reason: "A different recommendation explanation.",
        },
      }],
    };
    expect(planUpdate(base).planId).not.toBe(planUpdate(changedRecommendation).planId);
  });

  it("rejects choices for destinations outside the inspection", () => {
    expect(() => planUpdate(inspection(), { choices: { "AGENTS.md ": "skip" } }))
      .toThrow(/unknown update destination/);
  });

  it("rejects a forged add decision for a present or non-managed destination", () => {
    const base = inspection();
    const candidate = base.files[0]!;
    const forged = (overrides: Partial<typeof candidate>) => ({
      ...base,
      files: [{
        ...candidate,
        incomingOnly: true,
        ownership: "unmanaged" as const,
        incomingOwnership: "managed" as const,
        decision: {
          destination: candidate.destination,
          classification: "incoming-only" as const,
          defaultAction: "add" as const,
          allowedActions: ["add", "skip"] as const,
          reason: "Forged input",
        },
        ...overrides,
      }],
    });

    expect(() => planUpdate(forged({ localState: "present" }))).toThrow(/Add is not allowed/);
    expect(() => planUpdate(forged({ incomingOwnership: "user-config" }))).toThrow(/Add is not allowed/);
  });

  it("rejects a forged update decision when the inspected destination is missing", () => {
    const base = inspection();
    const candidate = base.files[0]!;
    const forged: UpdateInspection = {
      ...base,
      files: [{
        ...candidate,
        localState: "missing",
        currentHash: undefined,
        decision: {
          destination: candidate.destination,
          classification: "upstream-only",
          defaultAction: "update",
          allowedActions: ["update"],
          reason: "Forged update recommendation",
        },
      }],
    };

    expect(() => planUpdate(forged)).toThrow(/Update preconditions are not satisfied/);
  });

  it("rejects choices that the classifier did not allow", () => {
    expect(() =>
      planUpdate(inspection(), {
        choices: { "AGENTS.md": "restore" },
      }),
    ).toThrow(/not allowed/);
  });

  it("preserves the recommendation when the user selects a different action", () => {
    const plan = planUpdate(inspection(), {
      choices: { "AGENTS.md": "skip" },
    });

    expect(plan.decisions[0]).toMatchObject({
      defaultAction: "update",
      selectedAction: "skip",
    });

    expect(plan.operations).toHaveLength(0);
    expect(plan.skipped).toEqual(["AGENTS.md"]);
  });

  it("plans converged baseline sync separately from destination writes", () => {
    const input = inspection();
    const content = "# Converged instructions\\n";
    const incomingHash = createHash("sha256").update(content, "utf8").digest("hex");
    const convergedInspection: UpdateInspection = {
      ...input,
      files: [
        {
          ...input.files[0]!,
          currentHash: incomingHash,
          incomingHash,
          incomingContent: content,
          decision: {
            destination: "AGENTS.md",
            classification: "converged",
            defaultAction: "sync-baseline",
            allowedActions: ["sync-baseline", "skip"],
            reason: "Local content already matches incoming upstream content.",
          },
        },
      ],
    };

    const plan = planUpdate(convergedInspection);

    expect(plan.operations).toHaveLength(0);
    expect(plan.baselineSyncs).toEqual([
      {
        destination: "AGENTS.md",
        sourcePath: "core/AGENTS.md",
        baselinePath: ".agent-workflow/baselines/AGENTS.md",
        expectedBaseline: { state: "present", hash },
        nextBaselineHash: incomingHash,
        content,
      },
    ]);
  });

  it("plans recreation when the inspected baseline is missing", () => {
    const input = inspection();
    const content = "# Recreated baseline\n";
    const incomingHash = createHash("sha256").update(content, "utf8").digest("hex");
    const missingInspection: UpdateInspection = {
      ...input,
      files: [{
        ...input.files[0]!,
        baselineState: "missing",
        baselineHash: undefined,
        currentHash: incomingHash,
        incomingHash,
        incomingSourcePath: "core/new-guide.md",
        incomingContent: content,
        decision: {
          destination: "AGENTS.md",
          classification: "converged",
          defaultAction: "sync-baseline",
          allowedActions: ["sync-baseline", "skip"],
          reason: "Local content matches upstream and baseline is missing.",
        },
      }],
    };
    const plan = planUpdate(missingInspection);
    expect(plan.operations).toHaveLength(0);
    expect(plan.baselineSyncs[0]?.expectedBaseline).toEqual({ state: "missing" });
  });

  it("rejects baseline sync when incoming content does not match its inspected hash", () => {
    const input = inspection();
    const convergedInspection: UpdateInspection = {
      ...input,
      files: [
        {
          ...input.files[0]!,
          currentHash: "c".repeat(64),
          incomingHash: "c".repeat(64),
          decision: {
            destination: "AGENTS.md",
            classification: "converged",
            defaultAction: "sync-baseline",
            allowedActions: ["sync-baseline"],
            reason: "Local content already matches incoming upstream content.",
          },
        },
      ],
    };

    expect(() => planUpdate(convergedInspection)).toThrow(/hash does not match/);
  });

});
