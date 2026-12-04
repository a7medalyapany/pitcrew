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
        baselineAvailable: true,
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
});
