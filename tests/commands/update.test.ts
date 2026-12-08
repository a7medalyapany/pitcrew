import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyPreparedInit, prepareInit } from "../../src/commands/init.js";
import { applyPreparedUpdate, prepareUpdate } from "../../src/commands/update.js";

const temporaryDirectories: string[] = [];

async function makeTarget(): Promise<string> {
  const target = await mkdtemp(join(tmpdir(), "pitcrew-update-command-"));
  temporaryDirectories.push(target);
  return target;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("update command orchestration", () => {
  it("prepares a read-only preview for an installed project", async () => {
    const target = await makeTarget();
    const install = await prepareInit({ targetPath: target });
    await applyPreparedInit(install, install.requiredApprovalPaths);

    const prepared = await prepareUpdate({ targetPath: target });

    expect(prepared.plan.fromVersion).toBe("0.1.0");
    expect(prepared.requiredApprovalPaths).toEqual([]);
    expect(prepared.plan.operations).toEqual([]);
    expect(prepared.plan.decisions.some((item) => item.selectedAction === "keep-local")).toBe(true);
  });

  it("preserves local-only changes even when force is selected", async () => {
    const target = await makeTarget();
    const install = await prepareInit({ targetPath: target });
    await applyPreparedInit(install, install.requiredApprovalPaths);
    const destination = "workflow/task-lifecycle.md";
    const local = "User changes must be preserved.\n";
    await writeFile(join(target, destination), local, "utf8");

    const prepared = await prepareUpdate({ targetPath: target, force: true });
    const decision = prepared.plan.decisions.find((item) => item.destination === destination);

    expect(decision).toMatchObject({ classification: "local-only", selectedAction: "keep-local" });
    expect(prepared.requiredApprovalPaths).not.toContain(destination);
    expect(await readFile(join(target, destination), "utf8")).toBe(local);
  });

  it("fails closed when the target does not contain an installation", async () => {
    const target = await makeTarget();
    await expect(prepareUpdate({ targetPath: target })).rejects.toMatchObject({ code: "NOT_INSTALLED" });
  });

  it("does not accept arbitrary approval paths for an installed no-op plan", async () => {
    const target = await makeTarget();
    const install = await prepareInit({ targetPath: target });
    await applyPreparedInit(install, install.requiredApprovalPaths);
    const prepared = await prepareUpdate({ targetPath: target });

    await expect(applyPreparedUpdate(prepared, ["user-owned.txt"])).rejects.toMatchObject({ code: "APPROVAL_MISMATCH" });
  });
});
