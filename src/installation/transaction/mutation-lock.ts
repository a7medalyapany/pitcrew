import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

const METADATA_DIRECTORY = ".agent-workflow";
const LOCK_FILE = "mutation.lock";
const MAX_LOCK_BYTES = 4096;

export type MutationLockErrorCode =
  | "INVALID_ROOT"
  | "UNSAFE_METADATA_PATH"
  | "LOCK_HELD"
  | "LOCK_ACQUIRE_FAILED"
  | "LOCK_OWNERSHIP_LOST"
  | "LOCK_RELEASE_FAILED"
  | "METADATA_CLEANUP_FAILED";

export class MutationLockError extends Error {
  readonly code: MutationLockErrorCode;

  constructor(code: MutationLockErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "MutationLockError";
    this.code = code;
  }
}

export interface MutationLock {
  readonly targetRoot: string;
  /** Release only after verifying the lock record and file identity. */
  release(): Promise<void>;
}

interface DirectoryIdentity {
  readonly dev: number;
  readonly ino: number;
}

interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
}

/**
 * Acquire the exclusive lock reserved for Pitcrew filesystem mutations.
 * Existing locks always fail closed; stale or malformed locks are never
 * removed or stolen automatically. Only transaction-layer callers may use
 * this primitive to coordinate install, update, and uninstall writes.
 */
export async function acquireMutationLock(targetRoot: string): Promise<MutationLock> {
  const root = await verifyCanonicalRoot(targetRoot);
  const metadataPath = join(root, METADATA_DIRECTORY);
  const lockPath = join(metadataPath, LOCK_FILE);

  let createdMetadata = false;
  try {
    await mkdir(metadataPath, { mode: 0o700 });
    createdMetadata = true;
  } catch (error) {
    if (!isCode(error, "EEXIST")) {
      throw new MutationLockError("LOCK_ACQUIRE_FAILED", "Unable to prepare Pitcrew mutation coordination.", { cause: error });
    }
  }

  let metadataInfo;
  try {
    metadataInfo = await lstat(metadataPath);
  } catch (error) {
    throw new MutationLockError("UNSAFE_METADATA_PATH", "Pitcrew mutation metadata is unavailable.", { cause: error });
  }
  if (metadataInfo.isSymbolicLink() || !metadataInfo.isDirectory() || hasUnsafeDirectoryPermissions(metadataInfo.mode)) {
    throw new MutationLockError("UNSAFE_METADATA_PATH", "Pitcrew mutation metadata must be a real directory without group or other write access.");
  }
  const metadataIdentity: DirectoryIdentity = { dev: metadataInfo.dev, ino: metadataInfo.ino };

  const lockId = randomUUID();
  const record = JSON.stringify({
    schemaVersion: 1,
    lockId,
    targetRoot: root,
    pid: process.pid,
    acquiredAt: new Date().toISOString(),
  });
  const recordBytes = Buffer.from(record, "utf8");
  let lockHandle: FileHandle;
  try {
    await verifyCanonicalRoot(root);
    await assertDirectoryIdentity(metadataPath, metadataIdentity);
    lockHandle = await open(
      lockPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
  } catch (error) {
    if (isCode(error, "EEXIST")) {
      // Never inspect a competing lock to decide whether it is stale. Manual
      // review is required for every existing lock, including malformed ones.
      if (createdMetadata) await removeCreatedEmptyMetadata(metadataPath, metadataIdentity);
      throw new MutationLockError("LOCK_HELD", "A Pitcrew mutation lock already exists; no lock was replaced.");
    }
    if (createdMetadata) await removeCreatedEmptyMetadata(metadataPath, metadataIdentity);
    throw new MutationLockError("LOCK_ACQUIRE_FAILED", "Unable to create the Pitcrew mutation lock.", { cause: error });
  }

  let lockIdentity: FileIdentity;
  try {
    if (recordBytes.byteLength > MAX_LOCK_BYTES) throw new Error("Lock record exceeds its bound.");
    await lockHandle.writeFile(recordBytes);
    await lockHandle.sync();
    const info = await lockHandle.stat();
    if (!info.isFile()) throw new Error("Lock handle is not a regular file.");
    lockIdentity = { dev: info.dev, ino: info.ino };
  } catch (error) {
    // Preserve a partial lock as evidence and to prevent a competing mutator
    // from proceeding on uncertain ownership.
    await lockHandle.close().catch(() => undefined);
    throw new MutationLockError("LOCK_ACQUIRE_FAILED", "The mutation lock could not be safely initialized; preserve it for review.", { cause: error });
  }
  await lockHandle.close();
  await verifyCanonicalRoot(root);
  await assertDirectoryIdentity(metadataPath, metadataIdentity);
  let publishedInfo;
  try {
    publishedInfo = await lstat(lockPath);
  } catch (error) {
    throw new MutationLockError("LOCK_ACQUIRE_FAILED", "The newly created mutation lock changed before publication.", { cause: error });
  }
  if (publishedInfo.isSymbolicLink() || !publishedInfo.isFile() || !sameFileIdentity(publishedInfo, lockIdentity)) {
    throw new MutationLockError("LOCK_ACQUIRE_FAILED", "The newly created mutation lock changed before publication.");
  }

  let released = false;
  let releaseAttempt: Promise<void> | undefined;
  const release = (): Promise<void> => {
    if (released) return Promise.resolve();
    if (releaseAttempt) return releaseAttempt;
    releaseAttempt = releaseLock().catch((error: unknown) => {
      releaseAttempt = undefined;
      throw error;
    });
    return releaseAttempt;
  };
  const releaseLock = async (): Promise<void> => {
    await assertDirectoryIdentity(metadataPath, metadataIdentity);
    await verifyCanonicalRoot(root);

    let pathInfo;
    try {
      pathInfo = await lstat(lockPath);
    } catch (error) {
      throw new MutationLockError("LOCK_OWNERSHIP_LOST", "The mutation lock disappeared before release.", { cause: error });
    }
    if (pathInfo.isSymbolicLink() || !pathInfo.isFile() || !sameFileIdentity(pathInfo, lockIdentity)) {
      throw new MutationLockError("LOCK_OWNERSHIP_LOST", "The mutation lock was replaced; refusing to remove it.");
    }
    if (pathInfo.size > MAX_LOCK_BYTES) {
      throw new MutationLockError("LOCK_OWNERSHIP_LOST", "The mutation lock record exceeds its supported size.");
    }

    let reader: FileHandle;
    try {
      reader = await open(lockPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (error) {
      throw new MutationLockError("LOCK_RELEASE_FAILED", "Unable to verify ownership of the mutation lock.", { cause: error });
    }
    try {
      const openedInfo = await reader.stat();
      if (!openedInfo.isFile() || !sameFileIdentity(openedInfo, lockIdentity)) {
        throw new MutationLockError("LOCK_OWNERSHIP_LOST", "The mutation lock changed while ownership was checked.");
      }
      const boundedContents = Buffer.alloc(MAX_LOCK_BYTES + 1);
      let totalRead = 0;
      while (totalRead < boundedContents.byteLength) {
        const { bytesRead } = await reader.read(
          boundedContents,
          totalRead,
          boundedContents.byteLength - totalRead,
          totalRead,
        );
        if (bytesRead === 0) break;
        totalRead += bytesRead;
      }
      const contents = boundedContents.subarray(0, totalRead);
      const finalInfo = await reader.stat();
      if (
        contents.byteLength > MAX_LOCK_BYTES ||
        !sameFileIdentity(finalInfo, lockIdentity) ||
        !contents.equals(recordBytes)
      ) {
        throw new MutationLockError("LOCK_OWNERSHIP_LOST", "The mutation lock record no longer belongs to this operation.");
      }
    } catch (error) {
      if (error instanceof MutationLockError) throw error;
      throw new MutationLockError("LOCK_RELEASE_FAILED", "Unable to verify ownership of the mutation lock.", { cause: error });
    } finally {
      await reader.close().catch(() => undefined);
    }

    await assertDirectoryIdentity(metadataPath, metadataIdentity);
    let currentInfo;
    try {
      currentInfo = await lstat(lockPath);
    } catch (error) {
      throw new MutationLockError("LOCK_OWNERSHIP_LOST", "The mutation lock changed before release.", { cause: error });
    }
    if (currentInfo.isSymbolicLink() || !currentInfo.isFile() || !sameFileIdentity(currentInfo, lockIdentity)) {
      throw new MutationLockError("LOCK_OWNERSHIP_LOST", "The mutation lock was replaced; refusing to remove it.");
    }
    try {
      // Node path APIs do not provide portable inode-conditional unlink. This
      // final identity check narrows, but cannot eliminate, the TOCTOU window.
      await unlink(lockPath);
    } catch (error) {
      throw new MutationLockError("LOCK_RELEASE_FAILED", "Unable to release the Pitcrew mutation lock.", { cause: error });
    }
    released = true;

    if (createdMetadata) {
      try {
        await assertDirectoryIdentity(metadataPath, metadataIdentity);
        await rmdir(metadataPath);
      } catch (error) {
        if (isCode(error, "ENOTEMPTY") || isCode(error, "EEXIST")) return;
        if (isCode(error, "ENOENT")) return;
        throw new MutationLockError("METADATA_CLEANUP_FAILED", "The lock was released, but temporary metadata cleanup failed.", { cause: error });
      }
    }
  };
  return Object.freeze({ targetRoot: root, release });
}

async function verifyCanonicalRoot(targetRoot: string): Promise<string> {
  if (typeof targetRoot !== "string" || !targetRoot || !isAbsolute(targetRoot)) {
    throw new MutationLockError("INVALID_ROOT", "Mutation lock requires an absolute canonical project root.");
  }
  let info;
  try {
    info = await lstat(targetRoot);
  } catch (error) {
    throw new MutationLockError("INVALID_ROOT", "Mutation lock project root is unavailable.", { cause: error });
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new MutationLockError("INVALID_ROOT", "Mutation lock project root must be a real directory.");
  }
  let canonical: string;
  try {
    canonical = await realpath(targetRoot);
  } catch (error) {
    throw new MutationLockError("INVALID_ROOT", "Mutation lock project root cannot be canonicalized.", { cause: error });
  }
  if (!samePath(resolve(canonical), resolve(targetRoot))) {
    throw new MutationLockError("INVALID_ROOT", "Mutation lock project root must use its canonical real path.");
  }
  return canonical;
}

async function assertDirectoryIdentity(path: string, expected: DirectoryIdentity): Promise<void> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    throw new MutationLockError("UNSAFE_METADATA_PATH", "Pitcrew mutation metadata changed or disappeared.", { cause: error });
  }
  if (
    info.isSymbolicLink() ||
    !info.isDirectory() ||
    hasUnsafeDirectoryPermissions(info.mode) ||
    info.dev !== expected.dev ||
    info.ino !== expected.ino
  ) {
    throw new MutationLockError("UNSAFE_METADATA_PATH", "Pitcrew mutation metadata changed during lock ownership.");
  }
}

function hasUnsafeDirectoryPermissions(mode: number): boolean {
  return process.platform !== "win32" && (mode & 0o022) !== 0;
}

async function removeCreatedEmptyMetadata(path: string, expected: DirectoryIdentity): Promise<void> {
  try {
    await assertDirectoryIdentity(path, expected);
    await rmdir(path);
  } catch (error) {
    if (isCode(error, "ENOTEMPTY") || isCode(error, "EEXIST") || isCode(error, "ENOENT")) return;
  }
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function sameFileIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
