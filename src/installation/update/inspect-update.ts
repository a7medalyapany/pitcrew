import { createHash } from "node:crypto";
import { createSafeFileReader, SafeFileReadError } from "../../inspection/read-safe-file.js";
import { isSensitiveRelativePath } from "../../inspection/path-policy.js";
import { inspectInstallationState, ManifestStorageError, readManagedBaseline } from "../manifest/storage.js";
import type { RenderedTemplate } from "../../templates/renderer/types.js";
import { classifyUpdate } from "./classify-update.js";
import type { InspectedUpdateFile, UpdateFileState, UpdateInspection } from "./types.js";

const MAX_UPDATE_FILE_BYTES = 10 * 1024 * 1024;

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

  const incomingByPath = new Map<string, (typeof incoming.files)[number]>();
  for (const file of incoming.files) {
    const key = file.destination.toLowerCase();
    if (incomingByPath.has(key)) {
      throw new UpdateInspectionError("INVALID_INPUT", "Incoming template contains duplicate or case-colliding destinations.");
    }
    incomingByPath.set(key, file);
  }
  const reader = await createSafeFileReader(targetRoot);
  const files: InspectedUpdateFile[] = [];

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

    const rendered = incomingByPath.get(record.destination.toLowerCase());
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
    };
    const decision = classifyUpdate([input]).decisions[0]!;
    files.push(Object.freeze({
      ...input,
      decision,
      ...(rendered ? { incomingContent: rendered.content } : {}),
    }));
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
