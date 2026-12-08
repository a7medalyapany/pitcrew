import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fault = vi.hoisted(() => ({ failBaselinePublish: false, failLockRelease: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: async (source: string, destination: string) => {
      const normalizedDestination = destination.replaceAll("\\", "/");
      if (fault.failBaselinePublish && normalizedDestination.includes("/.agent-workflow/baselines/docs/guide.md")) {
        fault.failBaselinePublish = false;
        throw Object.assign(new Error("injected baseline publish failure"), { code: "EIO" });
      }
      return actual.link(source, destination);
    },
    unlink: async (path: string) => {
      if (fault.failLockRelease && path.replaceAll("\\", "/").endsWith("/.agent-workflow/mutation.lock")) {
        fault.failLockRelease = false;
        throw Object.assign(new Error("injected lock release failure"), { code: "EIO" });
      }
      return actual.unlink(path);
    },
  };
});

const { applyUpdatePlan } = await import("../../../src/installation/update/apply-update-plan.js");
const { planUpdate } = await import("../../../src/installation/update/plan-update.js");
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const oldText = "old upstream\n";
const nextText = "new upstream\n";
const roots: string[] = [];

afterEach(async () => {
  fault.failBaselinePublish = false;
  fault.failLockRelease = false;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("update transaction rollback", () => {
  it("restores destination and baseline and preserves a rolled-back journal after a write failure", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "pitcrew-update-rollback-")));
    roots.push(root);
    await mkdir(join(root, ".agent-workflow/baselines/docs"), { recursive: true });
    await mkdir(join(root, "docs"), { recursive: true });
    await writeFile(join(root, "docs/guide.md"), oldText);
    await writeFile(join(root, ".agent-workflow/baselines/docs/guide.md"), oldText);
    await writeFile(join(root, ".agent-workflow/manifest.json"), `${JSON.stringify({
      schemaVersion: 1, cliVersion: "0.1.0", templateVersion: "1.0.0", templateId: "core",
      templateSource: { type: "bundled" }, installedAt: "2026-12-08T00:00:00.000Z", profile: "standard", adapters: ["generic"],
      files: [{ destination: "docs/guide.md", sourcePath: "core/docs/guide.md", installedHash: hash(oldText), baselineHash: hash(oldText), classification: "managed", baselinePath: ".agent-workflow/baselines/docs/guide.md" }],
      createdDirectories: [], skippedConflicts: [],
    })}\n`);
    const inspection = {
      targetRoot: root, templateId: "core", currentTemplateVersion: "1.0.0", incomingTemplateVersion: "1.1.0",
      summary: { "incoming-only": 0, "destination-conflict": 0, "upstream-only": 1, "local-only": 0, "both-changed": 0, unchanged: 0, converged: 0, missing: 0, "upstream-removed": 0, "baseline-unavailable": 0, "ownership-protected": 0, uninspectable: 0 },
      files: [{
        destination: "docs/guide.md", ownership: "managed", incomingOwnership: "managed", incomingOnly: false,
        baselineHash: hash(oldText), currentHash: hash(oldText), incomingHash: hash(nextText), localState: "present", baselineState: "verified", incomingPresent: true,
        incomingSourcePath: "core/docs/guide.md", incomingContent: nextText,
        decision: { destination: "docs/guide.md", classification: "upstream-only", defaultAction: "update", allowedActions: ["update", "skip"], reason: "Only upstream changed." },
      }],
    } as const;
    const plan = planUpdate(inspection);
    fault.failBaselinePublish = true;
    await expect(applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
      transactionId: "rollback-case",
    })).rejects.toMatchObject({ code: "TRANSACTION_FAILED" });

    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(oldText);
    expect(await readFile(join(root, ".agent-workflow/baselines/docs/guide.md"), "utf8")).toBe(oldText);
    expect(JSON.parse(await readFile(join(root, ".agent-workflow/manifest.json"), "utf8")).templateVersion).toBe("1.0.0");
    const journal = JSON.parse(await readFile(join(root, ".agent-workflow/transactions/rollback-case/transaction.json"), "utf8"));
    expect(journal.status).toBe("rolled-back");
    expect(journal.failure).toContain("injected baseline publish failure");
  });

  it("reports lock release failure after commit without rolling back committed files", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "pitcrew-update-lock-release-")));
    roots.push(root);
    await mkdir(join(root, ".agent-workflow/baselines/docs"), { recursive: true });
    await mkdir(join(root, "docs"), { recursive: true });
    await writeFile(join(root, "docs/guide.md"), oldText);
    await writeFile(join(root, ".agent-workflow/baselines/docs/guide.md"), oldText);
    await writeFile(join(root, ".agent-workflow/manifest.json"), `${JSON.stringify({
      schemaVersion: 1, cliVersion: "0.1.0", templateVersion: "1.0.0", templateId: "core",
      templateSource: { type: "bundled" }, installedAt: "2026-12-08T00:00:00.000Z", profile: "standard", adapters: ["generic"],
      files: [{ destination: "docs/guide.md", sourcePath: "core/docs/guide.md", installedHash: hash(oldText), baselineHash: hash(oldText), classification: "managed", baselinePath: ".agent-workflow/baselines/docs/guide.md" }],
      createdDirectories: [], skippedConflicts: [],
    })}\n`);
    const inspection = {
      targetRoot: root, templateId: "core", currentTemplateVersion: "1.0.0", incomingTemplateVersion: "1.1.0",
      summary: { "incoming-only": 0, "destination-conflict": 0, "upstream-only": 1, "local-only": 0, "both-changed": 0, unchanged: 0, converged: 0, missing: 0, "upstream-removed": 0, "baseline-unavailable": 0, "ownership-protected": 0, uninspectable: 0 },
      files: [{
        destination: "docs/guide.md", ownership: "managed", incomingOwnership: "managed", incomingOnly: false,
        baselineHash: hash(oldText), currentHash: hash(oldText), incomingHash: hash(nextText), localState: "present", baselineState: "verified", incomingPresent: true,
        incomingSourcePath: "core/docs/guide.md", incomingContent: nextText,
        decision: { destination: "docs/guide.md", classification: "upstream-only", defaultAction: "update", allowedActions: ["update", "skip"], reason: "Only upstream changed." },
      }],
    } as const;
    const plan = planUpdate(inspection);
    fault.failLockRelease = true;
    const result = await applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
      transactionId: "lock-release-case",
    });
    expect(result).toMatchObject({ status: "committed", lockReleaseFailed: true });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(nextText);
    expect(JSON.parse(await readFile(join(root, ".agent-workflow/manifest.json"), "utf8")).templateVersion).toBe("1.1.0");
  });
});
