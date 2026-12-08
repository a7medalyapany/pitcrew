import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyUpdatePlan } from "../../../src/installation/update/apply-update-plan.js";
import { planUpdate } from "../../../src/installation/update/plan-update.js";
import { acquireMutationLock } from "../../../src/installation/transaction/mutation-lock.js";
import type { UpdateInspection } from "../../../src/installation/update/types.js";

const roots: string[] = [];
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const oldText = "old upstream\n";
const nextText = "new upstream\n";

async function makeRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pitcrew-update-exec-")));
  roots.push(root);
  await mkdir(join(root, ".agent-workflow", "baselines", "docs"), { recursive: true });
  await mkdir(join(root, "docs"), { recursive: true });
  await writeFile(join(root, "docs/guide.md"), oldText);
  await writeFile(join(root, ".agent-workflow/baselines/docs/guide.md"), oldText);
  await writeFile(join(root, ".agent-workflow/manifest.json"), `${JSON.stringify({
    schemaVersion: 1,
    cliVersion: "0.1.0",
    templateVersion: "1.0.0",
    templateId: "core",
    templateSource: { type: "bundled" },
    installedAt: "2026-12-08T00:00:00.000Z",
    profile: "standard",
    adapters: ["generic"],
    files: [{
      destination: "docs/guide.md",
      sourcePath: "core/docs/guide.md",
      installedHash: hash(oldText),
      baselineHash: hash(oldText),
      classification: "managed",
      baselinePath: ".agent-workflow/baselines/docs/guide.md",
    }],
    createdDirectories: [],
    skippedConflicts: [],
  }, null, 2)}\n`);
  return root;
}

afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

function updatePlan(root: string) {
  const file = {
    destination: "docs/guide.md",
    ownership: "managed" as const,
    incomingOwnership: "managed" as const,
    incomingOnly: false,
    baselineHash: hash(oldText),
    currentHash: hash(oldText),
    incomingHash: hash(nextText),
    localState: "present" as const,
    baselineState: "verified" as const,
    incomingPresent: true,
    incomingSourcePath: "core/docs/guide.md",
    incomingContent: nextText,
    decision: {
      destination: "docs/guide.md",
      classification: "upstream-only" as const,
      defaultAction: "update" as const,
      allowedActions: ["update", "skip"] as const,
      reason: "Only upstream changed.",
    },
  };
  const inspection: UpdateInspection = {
    targetRoot: root,
    templateId: "core",
    currentTemplateVersion: "1.0.0",
    incomingTemplateVersion: "1.1.0",
    files: [file],
    summary: {
      "incoming-only": 0, "destination-conflict": 0, "upstream-only": 1, "local-only": 0,
      "both-changed": 0, unchanged: 0, converged: 0, missing: 0, "upstream-removed": 0,
      "baseline-unavailable": 0, "ownership-protected": 0, uninspectable: 0,
    },
  };
  return planUpdate(inspection);
}

describe("applyUpdatePlan", () => {
  it("requires approval for each exact planned operation", async () => {
    const root = await makeRoot();
    const plan = updatePlan(root);
    await expect(applyUpdatePlan({ plan, approval: { planId: plan.planId, operationIds: [] } }))
      .rejects.toMatchObject({ code: "APPROVAL_MISMATCH" });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(oldText);
  });

  it("commits destination, baseline, and manifest version together", async () => {
    const root = await makeRoot();
    const plan = updatePlan(root);
    const result = await applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
      transactionId: "update-commit",
    });
    const manifest = JSON.parse(await readFile(join(root, ".agent-workflow/manifest.json"), "utf8")) as { templateVersion: string; files: Array<{ installedHash: string; baselineHash: string }> };
    expect(result.status).toBe("committed");
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(nextText);
    expect(await readFile(join(root, ".agent-workflow/baselines/docs/guide.md"), "utf8")).toBe(nextText);
    expect(manifest.templateVersion).toBe("1.1.0");
    expect(manifest.files[0]).toMatchObject({ installedHash: hash(nextText), baselineHash: hash(nextText) });
  });

  it("creates missing nested parent directories inside the approved update transaction", async () => {
    const root = await makeRoot();
    const content = "new nested asset\n";
    const inspection: UpdateInspection = {
      targetRoot: root,
      templateId: "core",
      currentTemplateVersion: "1.0.0",
      incomingTemplateVersion: "1.1.0",
      files: [{
        destination: "docs/new/sub/guide.md",
        ownership: "unmanaged",
        incomingOwnership: "managed",
        incomingOnly: true,
        baselineHash: undefined,
        currentHash: undefined,
        incomingHash: hash(content),
        localState: "missing",
        baselineState: "not-applicable",
        incomingPresent: true,
        incomingSourcePath: "core/docs/new/sub/guide.md",
        incomingContent: content,
        decision: {
          destination: "docs/new/sub/guide.md",
          classification: "incoming-only",
          defaultAction: "add",
          allowedActions: ["add", "skip"],
          reason: "New managed incoming file.",
        },
      }],
      summary: {
        "incoming-only": 1, "destination-conflict": 0, "upstream-only": 0, "local-only": 0,
        "both-changed": 0, unchanged: 0, converged: 0, missing: 0, "upstream-removed": 0,
        "baseline-unavailable": 0, "ownership-protected": 0, uninspectable: 0,
      },
    };
    const plan = planUpdate(inspection);
    await expect(applyUpdatePlan({ plan, approval: { planId: plan.planId, operationIds: [] } }))
      .rejects.toMatchObject({ code: "APPROVAL_MISMATCH" });
    await expect(readFile(join(root, "docs/new/sub/guide.md"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
      transactionId: "nested-add",
    })).resolves.toMatchObject({ status: "committed" });
    expect(await readFile(join(root, "docs/new/sub/guide.md"), "utf8")).toBe(content);
    expect(await readFile(join(root, ".agent-workflow/baselines/docs/new/sub/guide.md"), "utf8")).toBe(content);
  });

  it("rejects stale destination and baseline state before advancing metadata", async () => {
    const root = await makeRoot();
    const plan = updatePlan(root);
    await writeFile(join(root, ".agent-workflow/baselines/docs/guide.md"), "changed baseline\n");
    await expect(applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
    })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(oldText);
    expect(JSON.parse(await readFile(join(root, ".agent-workflow/manifest.json"), "utf8")).templateVersion).toBe("1.0.0");
  });

  it("rejects a destination changed after the update plan was reviewed", async () => {
    const root = await makeRoot();
    const plan = updatePlan(root);
    await writeFile(join(root, "docs/guide.md"), "local edit after review\n");
    await expect(applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
    })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe("local edit after review\n");
    expect(await readFile(join(root, ".agent-workflow/baselines/docs/guide.md"), "utf8")).toBe(oldText);
    expect(JSON.parse(await readFile(join(root, ".agent-workflow/manifest.json"), "utf8")).templateVersion).toBe("1.0.0");
  });

  it("blocks a same-root mutation when an authoritatively referenced journal is missing", async () => {
    const root = await makeRoot();
    const manifest = JSON.parse(await readFile(join(root, ".agent-workflow/manifest.json"), "utf8"));
    manifest.files[0].backupPath = ".agent-workflow/transactions/unfinished/backups/docs/guide.md";
    await writeFile(join(root, ".agent-workflow/manifest.json"), `${JSON.stringify(manifest)}\n`);
    const plan = updatePlan(root);
    await expect(applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
    })).rejects.toMatchObject({ code: "MUTATION_BLOCKED" });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(oldText);
    expect((await readFile(join(root, ".agent-workflow/manifest.json"), "utf8")).includes("unfinished")).toBe(true);
  });

  it("blocks overlapping valid journals while allowing a disjoint destination", async () => {
    for (const [id, destination, shouldBlock] of [
      ["overlap", "docs/guide.md", true],
      ["disjoint", "docs/other.md", false],
    ] as const) {
      const root = await makeRoot();
      const directory = join(root, ".agent-workflow/transactions", id);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "transaction.json"), `${JSON.stringify({
        schemaVersion: 1,
        transactionId: id,
        planId: "a".repeat(64),
        targetRoot: root,
        status: "applying",
        startedAt: "2026-12-08T00:00:00.000Z",
        entries: [{ operationId: `op-${id}`, destination, kind: "createFile", expectedHash: hash("pending"), state: "pending" }],
      })}\n`);
      const plan = updatePlan(root);
      const apply = applyUpdatePlan({
        plan,
        approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
        transactionId: `run-${id}`,
      });
      if (shouldBlock) await expect(apply).rejects.toMatchObject({ code: "MUTATION_BLOCKED" });
      else await expect(apply).resolves.toMatchObject({ status: "committed" });
      expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(shouldBlock ? oldText : nextText);
    }
  });

  it("does not treat an unreferenced missing journal as an unresolved transaction", async () => {
    const root = await makeRoot();
    await mkdir(join(root, ".agent-workflow/transactions/abandoned"), { recursive: true });
    const plan = updatePlan(root);
    await expect(applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
    })).resolves.toMatchObject({ status: "committed" });
  });

  it("fails closed on malformed journals at the update mutation boundary", async () => {
    const root = await makeRoot();
    const directory = join(root, ".agent-workflow/transactions/broken");
    await mkdir(directory, { recursive: true });
    const journal = join(directory, "transaction.json");
    await writeFile(journal, "{broken json");
    const plan = updatePlan(root);
    await expect(applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
    })).rejects.toMatchObject({ code: "MUTATION_BLOCKED" });
    expect(await readFile(journal, "utf8")).toBe("{broken json");
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(oldText);
  });

  it("fails closed on an oversized unreadable journal at the update mutation boundary", async () => {
    const root = await makeRoot();
    const directory = join(root, ".agent-workflow/transactions/oversized");
    await mkdir(directory, { recursive: true });
    const journal = join(directory, "transaction.json");
    await writeFile(journal, Buffer.alloc(1024 * 1024 + 1, 0x20));
    const plan = updatePlan(root);
    await expect(applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
    })).rejects.toMatchObject({ code: "MUTATION_BLOCKED" });
    expect((await readFile(journal)).byteLength).toBe(1024 * 1024 + 1);
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(oldText);
  });

  it("does not mutate while another Pitcrew transaction holds the shared root lock", async () => {
    const root = await makeRoot();
    const lock = await acquireMutationLock(root);
    const plan = updatePlan(root);
    await expect(applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
    })).rejects.toMatchObject({ code: "LOCK_HELD" });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(oldText);
    await lock.release();
  });

  it("allows an unrelated root to proceed when another root has an ambiguous journal", async () => {
    const blockedRoot = await makeRoot();
    const otherRoot = await makeRoot();
    const brokenDirectory = join(blockedRoot, ".agent-workflow/transactions/broken");
    await mkdir(brokenDirectory, { recursive: true });
    await writeFile(join(brokenDirectory, "transaction.json"), "not json");
    const plan = updatePlan(otherRoot);
    await expect(applyUpdatePlan({
      plan,
      approval: { planId: plan.planId, operationIds: plan.operations.map((operation) => operation.id) },
    })).resolves.toMatchObject({ status: "committed" });
    expect(await readFile(join(otherRoot, "docs/guide.md"), "utf8")).toBe(nextText);
    expect(await readFile(join(blockedRoot, "docs/guide.md"), "utf8")).toBe(oldText);
  });

  it("synchronizes a metadata-only skipped update transactionally", async () => {
    const root = await makeRoot();
    const plan = planUpdate({
      targetRoot: root,
      templateId: "core",
      currentTemplateVersion: "1.0.0",
      incomingTemplateVersion: "1.1.0",
      files: [{
        destination: "docs/guide.md", ownership: "managed", incomingOwnership: "managed", incomingOnly: false,
        baselineHash: hash(oldText), currentHash: hash(oldText), incomingHash: hash(nextText), localState: "present",
        baselineState: "verified", incomingPresent: true, incomingSourcePath: "core/docs/guide.md", incomingContent: nextText,
        decision: { destination: "docs/guide.md", classification: "upstream-only", defaultAction: "update", allowedActions: ["update", "skip"], reason: "Only upstream changed." },
      }],
      summary: {
        "incoming-only": 0, "destination-conflict": 0, "upstream-only": 1, "local-only": 0,
        "both-changed": 0, unchanged: 0, converged: 0, missing: 0, "upstream-removed": 0,
        "baseline-unavailable": 0, "ownership-protected": 0, uninspectable: 0,
      },
    }, { choices: { "docs/guide.md": "skip" } });
    await expect(applyUpdatePlan({ plan, approval: { planId: plan.planId, operationIds: [] } }))
      .resolves.toMatchObject({ status: "committed" });
    const manifest = JSON.parse(await readFile(join(root, ".agent-workflow/manifest.json"), "utf8"));
    expect(manifest.templateVersion).toBe("1.1.0");
    expect(manifest.skippedConflicts).toContainEqual(expect.objectContaining({ destination: "docs/guide.md", decision: "skipped" }));
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(oldText);
  });

  it("preserves an existing unmanaged incoming destination as a conflict", async () => {
    const root = await makeRoot();
    const existing = "user-owned content\n";
    await mkdir(join(root, "docs/new/sub"), { recursive: true });
    await writeFile(join(root, "docs/new/sub/guide.md"), existing);
    const content = "upstream content\n";
    const destination = "docs/new/sub/guide.md";
    const plan = planUpdate({
      targetRoot: root, templateId: "core", currentTemplateVersion: "1.0.0", incomingTemplateVersion: "1.1.0",
      files: [{
        destination, ownership: "unmanaged", incomingOwnership: "managed", incomingOnly: true,
        baselineHash: undefined, currentHash: hash(existing), incomingHash: hash(content), localState: "present",
        baselineState: "not-applicable", incomingPresent: true, incomingSourcePath: "core/docs/new/sub/guide.md", incomingContent: content,
        decision: { destination, classification: "destination-conflict", defaultAction: "skip", allowedActions: ["skip"], reason: "Existing unmanaged destination." },
      }],
      summary: {
        "incoming-only": 0, "destination-conflict": 1, "upstream-only": 0, "local-only": 0,
        "both-changed": 0, unchanged: 0, converged: 0, missing: 0, "upstream-removed": 0,
        "baseline-unavailable": 0, "ownership-protected": 0, uninspectable: 0,
      },
    });
    await expect(applyUpdatePlan({ plan, approval: { planId: plan.planId, operationIds: [] } }))
      .resolves.toMatchObject({ status: "committed" });
    expect(await readFile(join(root, destination), "utf8")).toBe(existing);
    expect(JSON.parse(await readFile(join(root, ".agent-workflow/manifest.json"), "utf8")).files)
      .not.toEqual(expect.arrayContaining([expect.objectContaining({ destination })]));
  });
});
