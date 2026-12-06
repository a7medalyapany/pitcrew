import { createHash } from "node:crypto";
import { lstat, opendir } from "node:fs/promises";
import { join } from "node:path";
import { createSafeFileReader, SafeFileReadError } from "../../inspection/read-safe-file.js";
import { isSensitiveRelativePath } from "../../inspection/path-policy.js";
import { inspectInstallationState, ManifestStorageError, readManagedBaseline } from "../manifest/storage.js";
import { manifestRelativePathSchema } from "../manifest/schema.js";
import type { RenderedTemplate } from "../../templates/renderer/types.js";
import { classifyUpdate } from "./classify-update.js";
import type { InspectedUpdateFile, UpdateFileState, UpdateInspection } from "./types.js";

const MAX_UPDATE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_UPDATE_FILES = 10_000;
const MAX_UPDATE_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_UPDATE_PATH_SEGMENTS = 100_000;
const MAX_CASE_DIRECTORY_ENTRIES = 50_000;
const MAX_CASE_INSPECTION_ENTRIES = 100_000;

export class UpdateInspectionError extends Error {
  readonly code: "NOT_INSTALLED" | "INCOMPLETE" | "TEMPLATE_MISMATCH" | "METADATA_MISMATCH" | "INVALID_INPUT";
  constructor(code: UpdateInspectionError["code"], message: string) {
    super(message);
    this.name = "UpdateInspectionError";
    this.code = code;
  }
}
function mapReadState(error: unknown): UpdateFileState {
  if (!(error instanceof SafeFileReadError)) return "unreadable";
  switch (error.code) {
    case "NOT_FOUND": return "missing";
    case "NOT_REGULAR_FILE": return "wrong-type";
    case "UNSAFE_PATH":
    case "INVALID_PATH":
    case "SENSITIVE_PATH": return "unsafe-path";
    case "TOO_LARGE": return "unsupported";
    default: return "unreadable";
  }
}

/** Read-only comparison of the installed manifest against a rendered incoming template. */
export async function inspectUpdate(
  targetRoot: string,
  incoming: RenderedTemplate,
): Promise<UpdateInspection> {
  const state = await inspectInstallationState(targetRoot);
  if (state.status === "not-installed") {
    throw new UpdateInspectionError("NOT_INSTALLED", "Pitcrew is not installed in this project.");
  }
  if (state.status === "incomplete") {
    throw new UpdateInspectionError("INCOMPLETE", "Pitcrew metadata exists but the installation manifest is missing.");
  }
  const manifest = state.manifest;
  if (manifest.templateId !== incoming.templateId) {
    throw new UpdateInspectionError("TEMPLATE_MISMATCH", "The incoming template does not match the installed template ID.");
  }

  if (
    manifest.profile !== incoming.profile ||
    manifest.adapters.length !== incoming.adapters.length ||
    manifest.adapters.some((adapter, index) => adapter !== incoming.adapters[index])
  ) {
    throw new UpdateInspectionError(
      "METADATA_MISMATCH",
      "Changing the installed profile or adapter selection is not supported by this update planner.",
    );
  }

  if (!Array.isArray(incoming.files) || incoming.files.length > MAX_UPDATE_FILES) {
    throw new UpdateInspectionError("INVALID_INPUT", "Incoming template exceeds the supported file count.");
  }
  const incomingByPath = new Map<string, (typeof incoming.files)[number]>();
  let totalIncomingBytes = 0;
  let totalPathSegments = 0;
  for (const file of incoming.files) {
    if (!file || typeof file !== "object" || typeof file.destination !== "string" || typeof file.content !== "string" || typeof file.source !== "string") {
      throw new UpdateInspectionError("INVALID_INPUT", "Incoming template contains a malformed file entry.");
    }
    const key = file.destination.toLocaleLowerCase("en-US");
    if (
      !manifestRelativePathSchema.safeParse(file.destination).success ||
      !manifestRelativePathSchema.safeParse(file.source).success ||
      isSensitiveRelativePath(file.destination) ||
      isReservedMetadataPath(file.destination)
    ) {
      throw new UpdateInspectionError("INVALID_INPUT", "Incoming template contains an unsafe or reserved destination.");
    }
    const contentBytes = Buffer.byteLength(file.content, "utf8");
    if (contentBytes > MAX_UPDATE_FILE_BYTES) {
      throw new UpdateInspectionError("INVALID_INPUT", "Incoming template contains a file that exceeds the update size limit.");
    }
    totalIncomingBytes += contentBytes;
    totalPathSegments += file.destination.split("/").length + file.source.split("/").length;
    if (totalIncomingBytes > MAX_UPDATE_TOTAL_BYTES || totalPathSegments > MAX_UPDATE_PATH_SEGMENTS) {
      throw new UpdateInspectionError("INVALID_INPUT", "Incoming template exceeds the supported aggregate size or path complexity limit.");
    }
    if (incomingByPath.has(key)) {
      throw new UpdateInspectionError("INVALID_INPUT", "Incoming template contains duplicate or case-colliding destinations.");
    }
    incomingByPath.set(key, file);
  }
  const orderedIncomingPaths = [...incomingByPath.keys()].sort();
  for (let index = 1; index < orderedIncomingPaths.length; index += 1) {
    if (orderedIncomingPaths[index]!.startsWith(`${orderedIncomingPaths[index - 1]!}/`)) {
      throw new UpdateInspectionError("INVALID_INPUT", "Incoming template contains overlapping file destinations.");
    }
  }
  const reader = await createSafeFileReader(targetRoot);
  const inspectIncomingDestination = createIncomingDestinationInspector(targetRoot);
  const files: InspectedUpdateFile[] = [];
  const manifestByPath = new Map(manifest.files.map((record) => [record.destination.toLocaleLowerCase("en-US"), record]));

  for (const record of manifest.files) {
    // Sensitive destinations are never read, even if a historical manifest contains one.
    let localState: UpdateFileState = "present";
    let currentHash: string | undefined;
    if (isSensitiveRelativePath(record.destination)) {
      localState = "unsafe-path";
    } else {
      try {
        currentHash = (await reader.read(record.destination, MAX_UPDATE_FILE_BYTES)).sha256;
      } catch (error) {
        localState = mapReadState(error);
      }
    }

    const rendered = incomingByPath.get(record.destination.toLocaleLowerCase("en-US"));
    if (rendered && rendered.destination !== record.destination) {
      throw new UpdateInspectionError("INVALID_INPUT", "Incoming template changes the case of an installed destination.");
    }
    const incomingPresent = rendered !== undefined;
    let baselineHash: string | undefined;
    let baselineState: "verified" | "missing" | "invalid" | "not-applicable" = "not-applicable";
    if (record.classification === "managed") {
      try {
        await readManagedBaseline(targetRoot, record);
        baselineHash = record.baselineHash;
        baselineState = "verified";
      } catch (error) {
        baselineState = error instanceof ManifestStorageError && error.code === "BASELINE_MISSING"
          ? "missing"
          : "invalid";
      }
    }

    const input = {
      destination: record.destination,
      baselineHash,
      currentHash,
      incomingHash: rendered ? createSha256(rendered.content) : undefined,
      localState,
      baselineState,
      incomingPresent,
      ownership: record.classification,
      incomingOnly: false,
      ...(rendered ? { incomingOwnership: rendered.ownership } : {}),
    };
    const decision = classifyUpdate([input]).decisions[0]!;
    files.push(Object.freeze({
      ...input,
      decision,
      ...(rendered ? { incomingSourcePath: rendered.source, incomingContent: rendered.content } : {}),
    }));
  }

  for (const [key, rendered] of incomingByPath) {
    if (manifestByPath.has(key)) continue;
    let localState: UpdateFileState = "present";
    const currentHash: string | undefined = undefined;
    const destinationState = await inspectIncomingDestination(rendered.destination);
    if (destinationState === "missing") {
      localState = "missing";
    } else if (destinationState === "case-collision") {
      localState = "case-collision";
    } else if (destinationState === "ancestor-conflict") {
      localState = "ancestor-conflict";
    } else if (destinationState === "unsafe-path") {
      localState = "unsafe-path";
    } else if (destinationState === "unreadable") {
      localState = "unreadable";
    } else {
      // An unmanifested destination is never eligible for replacement. Its
      // existence is enough to report a conflict; do not read its contents.
      localState = "present";
    }

    const input = {
      destination: rendered.destination,
      baselineHash: undefined,
      currentHash,
      incomingHash: createSha256(rendered.content),
      localState,
      baselineState: "not-applicable" as const,
      incomingPresent: true,
      ownership: "unmanaged" as const,
      incomingOwnership: rendered.ownership,
      incomingOnly: true,
    };
    const decision = classifyUpdate([input]).decisions[0]!;
    files.push(Object.freeze({ ...input, decision, incomingSourcePath: rendered.source, incomingContent: rendered.content }));
  }

  const classified = classifyUpdate(files);
  return Object.freeze({
    targetRoot,
    templateId: manifest.templateId,
    currentTemplateVersion: manifest.templateVersion,
    incomingTemplateVersion: incoming.templateVersion,
    files: Object.freeze(files),
    summary: classified.summary,
  });
}

function createSha256(content: string): string {
  // Keep the inspection module independent of filesystem writes.
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function isReservedMetadataPath(path: string): boolean {
  const key = path.toLocaleLowerCase("en-US");
  return key === ".agent-workflow/config.json" ||
    key === ".agent-workflow/manifest.json" ||
    key === ".agent-workflow/baselines" || key.startsWith(".agent-workflow/baselines/") ||
    key === ".agent-workflow/transactions" || key.startsWith(".agent-workflow/transactions/") ||
    key === ".agent-workflow/update-conflicts" || key.startsWith(".agent-workflow/update-conflicts/");
}

type IncomingDestinationState = "missing" | "exact" | "case-collision" | "ancestor-conflict" | "unsafe-path" | "unreadable";

interface CachedDirectoryNames {
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly result: ReadonlyMap<string, readonly string[]> | undefined;
}

/** Check path spelling without reading arbitrary project file contents.
 *
 * Node's path-based filesystem APIs cannot eliminate parent-component TOCTOU
 * races. The mutation layer must repeat destination checks immediately before
 * writing and retain the documented platform limitation.
 */
function createIncomingDestinationInspector(root: string): (relativePath: string) => Promise<IncomingDestinationState> {
  const directoryCache = new Map<string, CachedDirectoryNames>();
  let inspectedEntries = 0;

  return async (relativePath) => {
    let current = root;
    const segments = relativePath.split("/");
    for (const [index, segment] of segments.entries()) {
      let parentInfo;
      try {
        parentInfo = await lstat(current);
      } catch {
        return "unreadable";
      }
      if (parentInfo.isSymbolicLink() || !parentInfo.isDirectory()) return "unsafe-path";

      let cached = directoryCache.get(current);
      if (!cached || !sameDirectoryState(cached, parentInfo)) {
        if (inspectedEntries >= MAX_CASE_INSPECTION_ENTRIES) return "unreadable";
        let directory;
        try {
          directory = await opendir(current);
        } catch {
          return "unreadable";
        }

        const entries = new Map<string, string[]>();
        let count = 0;
        let exceededLimit = false;
        try {
          for await (const entry of directory) {
            count += 1;
            inspectedEntries += 1;
            if (count > MAX_CASE_DIRECTORY_ENTRIES || inspectedEntries > MAX_CASE_INSPECTION_ENTRIES) {
              exceededLimit = true;
              break;
            }
            const key = entry.name.toLocaleLowerCase("en-US");
            const names = entries.get(key) ?? [];
            names.push(entry.name);
            entries.set(key, names);
          }
        } catch {
          return "unreadable";
        } finally {
          await directory.close().catch(() => undefined);
        }

        let afterInfo;
        try {
          afterInfo = await lstat(current);
        } catch {
          return "unreadable";
        }
        if (!sameDirectoryState(parentInfo, afterInfo) || exceededLimit) {
          cached = {
            dev: parentInfo.dev,
            ino: parentInfo.ino,
            mtimeMs: parentInfo.mtimeMs,
            ctimeMs: parentInfo.ctimeMs,
            result: undefined,
          };
        } else {
          cached = {
            dev: parentInfo.dev,
            ino: parentInfo.ino,
            mtimeMs: parentInfo.mtimeMs,
            ctimeMs: parentInfo.ctimeMs,
            result: entries,
          };
        }
        directoryCache.set(current, cached);
      }

      if (!cached.result) return "unreadable";
      const matches = cached.result.get(segment.toLocaleLowerCase("en-US")) ?? [];
      if (matches.length === 0) return "missing";
      if (matches.length > 1 || matches[0] !== segment) return "case-collision";

      current = join(current, matches[0]!);
      try {
        const childInfo = await lstat(current);
        if (childInfo.isSymbolicLink()) return "unsafe-path";
        if (index < segments.length - 1 && !childInfo.isDirectory()) return "ancestor-conflict";
      } catch {
        return "unreadable";
      }
    }
    return "exact";
  };
}

function sameDirectoryState(
  left: Pick<CachedDirectoryNames, "dev" | "ino" | "mtimeMs" | "ctimeMs"> | Awaited<ReturnType<typeof lstat>>,
  right: Pick<CachedDirectoryNames, "dev" | "ino" | "mtimeMs" | "ctimeMs"> | Awaited<ReturnType<typeof lstat>>,
): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
