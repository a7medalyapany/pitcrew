import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { planUpdate } from "../../../src/installation/update/index.js";
import type { UpdateInspection } from "../../../src/installation/update/types.js";

const hash = "a".repeat(64);

function inspection(): UpdateInspection {
  return {
    targetRoot: "/tmp/project",
    templateId: "standard",
    currentTemplateVersion: "1.0.0",
    incomingTemplateVersion: "1.1.0",
    summary: {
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
        incomingHash: "b".repeat(64),
        localState: "present",
        baselineState: "verified",
        incomingPresent: true,
        decision: {
          destination: "AGENTS.md",
          classification: "upstream-only",
          defaultAction: "update",
          allowedActions: ["update", "skip"],
          reason: "Only upstream changed.",
        },
        incomingContent: "# New instructions\\n",
        ownership: "managed",
      },
    ],
  };
}

describe("planUpdate", () => {
  it("creates a write-free plan with upstream content and an existing hash precondition", () => {
    const plan = planUpdate(inspection());
    expect(plan.operations).toEqual([
      {
        destination: "AGENTS.md",
        action: "update",
        content: "# New instructions\\n",
        expectedExistingHash: hash,
        ownership: "managed",
      },
    ]);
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
