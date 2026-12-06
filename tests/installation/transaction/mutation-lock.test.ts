import { chmod, lstat, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireMutationLock, MutationLockError } from "../../../src/installation/transaction/mutation-lock.js";

const roots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pitcrew-mutation-lock-")));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("mutation lock", () => {
  it("admits one concurrent owner and rejects every competing acquisition", async () => {
    const root = await makeRoot();
    const results = await Promise.allSettled([
      acquireMutationLock(root),
      acquireMutationLock(root),
    ]);
    const acquired = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    expect(acquired).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ reason: { code: "LOCK_HELD" } });
    if (acquired[0]?.status === "fulfilled") await acquired[0].value.release();
  });

  it.each([
    ["stale record", JSON.stringify({ schemaVersion: 1, lockId: "old", targetRoot: "/stale", pid: 1 })],
    ["malformed record", "{not-json"],
  ])("does not steal an existing %s lock", async (_label, content) => {
    const root = await makeRoot();
    const metadata = join(root, ".agent-workflow");
    const lockPath = join(metadata, "mutation.lock");
    await mkdir(metadata);
    await writeFile(lockPath, content);

    await expect(acquireMutationLock(root)).rejects.toMatchObject({
      name: "MutationLockError",
      code: "LOCK_HELD",
    } satisfies Partial<MutationLockError>);
    expect(await readFile(lockPath, "utf8")).toBe(content);
  });

  it("rejects symlinked metadata and lock paths without following them", async () => {
    if (process.platform === "win32") return;
    const root = await makeRoot();
    const outside = join(root, "outside");
    await mkdir(outside);
    await symlink(outside, join(root, ".agent-workflow"), "dir");
    await expect(acquireMutationLock(root)).rejects.toMatchObject({ code: "UNSAFE_METADATA_PATH" });

    const otherRoot = await makeRoot();
    const otherMetadata = join(otherRoot, ".agent-workflow");
    const targetLock = join(otherRoot, "owned-lock");
    await mkdir(otherMetadata);
    await writeFile(targetLock, "owned elsewhere");
    await symlink(targetLock, join(otherMetadata, "mutation.lock"));
    await expect(acquireMutationLock(otherRoot)).rejects.toMatchObject({ code: "LOCK_HELD" });
    expect(await readFile(targetLock, "utf8")).toBe("owned elsewhere");
  });

  it("fails closed on broadly writable existing metadata without changing its permissions", async () => {
    if (process.platform === "win32") return;
    const root = await makeRoot();
    const metadata = join(root, ".agent-workflow");
    await mkdir(metadata, { mode: 0o700 });
    await chmod(metadata, 0o777);

    await expect(acquireMutationLock(root)).rejects.toMatchObject({
      name: "MutationLockError",
      code: "UNSAFE_METADATA_PATH",
    } satisfies Partial<MutationLockError>);
    expect((await lstat(metadata)).mode & 0o777).toBe(0o777);
    await expect(lstat(join(metadata, "mutation.lock"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("cleans fresh empty metadata after pre-mutation failure and serializes release", async () => {
    const root = await makeRoot();
    const lock = await acquireMutationLock(root);
    const lockPath = join(root, ".agent-workflow", "mutation.lock");
    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ targetRoot: root });

    try {
      throw new Error("pre-mutation validation failed");
    } catch {
      await Promise.all([lock.release(), lock.release()]);
    }
    await expect(readFile(lockPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(root, ".agent-workflow"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lock.release()).resolves.toBeUndefined();
  });

  it("refuses to release an in-place tampered lock record", async () => {
    const root = await makeRoot();
    const lock = await acquireMutationLock(root);
    const lockPath = join(root, ".agent-workflow", "mutation.lock");
    await writeFile(lockPath, "tampered but same path\n");

    await expect(lock.release()).rejects.toMatchObject({
      name: "MutationLockError",
      code: "LOCK_OWNERSHIP_LOST",
    } satisfies Partial<MutationLockError>);
    expect(await readFile(lockPath, "utf8")).toBe("tampered but same path\n");
  });

  it("preserves pre-existing metadata and refuses to release a replaced lock", async () => {
    const root = await makeRoot();
    const metadata = join(root, ".agent-workflow");
    await mkdir(metadata);
    const lock = await acquireMutationLock(root);
    const lockPath = join(metadata, "mutation.lock");
    await rm(lockPath);
    await writeFile(lockPath, "replacement lock");

    await expect(lock.release()).rejects.toMatchObject({
      name: "MutationLockError",
      code: "LOCK_OWNERSHIP_LOST",
    } satisfies Partial<MutationLockError>);
    expect(await readFile(lockPath, "utf8")).toBe("replacement lock");
    expect((await lstat(metadata)).isDirectory()).toBe(true);
  });

  it("rejects a noncanonical symlink root", async () => {
    if (process.platform === "win32") return;
    const root = await makeRoot();
    const alias = `${root}-alias`;
    roots.push(alias);
    await symlink(root, alias, "dir");

    await expect(acquireMutationLock(alias)).rejects.toMatchObject({
      name: "MutationLockError",
      code: "INVALID_ROOT",
    } satisfies Partial<MutationLockError>);
  });
});
