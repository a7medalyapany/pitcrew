import { createHash, randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { createSafeFileReader } from "../../inspection/read-safe-file.js";
import type { InstallOperation, InstallPlan } from "../../planning/types.js";
import { installationManifestSchema, type InstallationManifest } from "../manifest/schema.js";
import { INSTALLATION_MANIFEST_PATH, INSTALLATION_BASELINES_DIRECTORY, inspectInstallationStateWithManifestHash } from "../manifest/storage.js";
import { applyInstallPlan } from "../transaction/apply-install-plan.js";
import { InstallTransactionError } from "../transaction/errors.js";
import type { InstallTransactionResult } from "../transaction/apply-install-plan.js";
import type { PlannedBaselineSync, PlannedUpdateFile, UpdatePlan } from "./types.js";

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");
const safePath = (value: string): boolean => /^[^/\\]+(?:\/[^/\\]+)*$/.test(value) && value.split("/").every((part) => part !== "." && part !== ".." && !/^[a-zA-Z]:/.test(part));
// Reserve one transaction slot for manifest synchronization; each selected
// file can also require one baseline write.
const MAX_UPDATE_ACTIONS = 9_999;
const MAX_UPDATE_BYTES = 100 * 1024 * 1024;

export interface ApplyUpdatePlanInput {
  readonly plan: UpdatePlan;
  /** Approval binds the complete reviewed plan and each exact file operation. */
  readonly approval: { readonly planId: string; readonly operationIds: readonly string[] };
  readonly transactionId?: string;
}

/** Apply a reviewed update and synchronize its manifest/baselines in one transaction. */
export async function applyUpdatePlan(input: ApplyUpdatePlanInput): Promise<InstallTransactionResult> {
  const { plan, approval } = input;
  if (!plan || !/^[a-f0-9]{64}$/i.test(plan.planId) || typeof plan.identity !== "string" || sha256(plan.identity) !== plan.planId || approval?.planId !== plan.planId ||
      !Array.isArray(plan.operations) || !Array.isArray(plan.baselineSyncs) ||
      !Array.isArray(plan.decisions) || !Array.isArray(plan.requiresReview) || !Array.isArray(plan.conflicts) ||
      !Array.isArray(approval.operationIds) || plan.operations.length + plan.baselineSyncs.length > MAX_UPDATE_ACTIONS || plan.requiresReview.length > 0) {
    throw new InstallTransactionError("INVALID_PLAN", "The update plan is invalid, requires review, or is not approved.");
  }
  verifyPlanIdentity(plan);
  if (input.transactionId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(input.transactionId)) {
    throw new InstallTransactionError("INVALID_PLAN", "Transaction ID is not a safe path segment.");
  }
  const state = await inspectInstallationStateWithManifestHash(plan.targetRoot);
  if (state.status !== "installed" || state.manifest.templateId !== plan.templateId || state.manifest.templateVersion !== plan.fromVersion) {
    throw new InstallTransactionError("PRECONDITION_FAILED", "Installed manifest no longer matches the update plan.");
  }
  const currentManifest = state.manifest;
  const manifestHash = state.manifestHash;
  const transactionId = input.transactionId ?? randomUUID();
  const records = new Map(currentManifest.files.map((file) => [file.destination, file]));
  const operations: InstallOperation[] = [];
  const files = Object.create(null) as Record<string, string>;
  const approvedIds: string[] = [];
  const writeDestinations = new Set<string>();
  let totalContentBytes = 0;

  for (const operation of plan.operations) {
    validatePlannedFile(operation);
    totalContentBytes += Buffer.byteLength(operation.content, "utf8");
    if (totalContentBytes > MAX_UPDATE_BYTES) throw new InstallTransactionError("INVALID_PLAN", "Update plan exceeds the supported aggregate content limit.");
    const previous = records.get(operation.destination);
    const kind: InstallOperation["kind"] = operation.action === "add" || operation.action === "restore" ? "createFile" : "updateFile";
    if (kind === "createFile") {
      if ((operation.action === "add" && previous) || (operation.action === "restore" && (!previous || previous.classification !== "managed")) || operation.expectedExistingHash !== undefined) throw stale(operation.destination);
    } else {
      if (!previous || previous.classification !== "managed" || !operation.expectedExistingHash || await readHash(plan.targetRoot, operation.destination) !== operation.expectedExistingHash) throw stale(operation.destination);
    }
    const id = transactionOperationId("update", operation.id, operation.destination);
    const transactionOperation: InstallOperation = Object.freeze({
      id, kind, destination: operation.destination, contentHash: operation.contentHash,
      ...(kind === "updateFile" ? { existingHash: operation.expectedExistingHash } : {}),
      ownership: "managed", reason: "Explicitly approved update operation.", approval: "required",
    });
    operations.push(transactionOperation);
    files[operation.destination] = operation.content;
    approvedIds.push(id);
    writeDestinations.add(operation.destination);
    const baselinePath = `${INSTALLATION_BASELINES_DIRECTORY}/${operation.destination}`;
    const backupPath = kind === "updateFile" ? `.agent-workflow/transactions/${transactionId}/backups/${operation.destination}` : undefined;
    records.set(operation.destination, Object.freeze({
      destination: operation.destination,
      sourcePath: operation.sourcePath,
      installedHash: operation.contentHash,
      baselineHash: operation.contentHash,
      classification: "managed",
      baselinePath,
      ...(backupPath ? { backupPath } : {}),
    }));
    const currentBaselineHash = await tryReadHash(plan.targetRoot, baselinePath);
    if (operation.action === "add" && currentBaselineHash !== undefined) throw stale(baselinePath);
    if (previous?.classification === "managed" && currentBaselineHash !== undefined && currentBaselineHash !== previous.baselineHash) throw stale(baselinePath);
    if (operation.action === "update" && (previous?.classification !== "managed" || currentBaselineHash === undefined || currentBaselineHash !== previous.baselineHash)) throw stale(baselinePath);
    addMetadataWrite(operations, files, approvedIds, writeDestinations, baselinePath, operation.content, currentBaselineHash);
  }

  for (const sync of plan.baselineSyncs) {
    validateBaselineSync(sync);
    totalContentBytes += Buffer.byteLength(sync.content, "utf8");
    if (totalContentBytes > MAX_UPDATE_BYTES) throw new InstallTransactionError("INVALID_PLAN", "Update plan exceeds the supported aggregate content limit.");
    const record = records.get(sync.destination);
    if (!record || record.classification !== "managed") throw stale(sync.destination);
    const baselinePath = `${INSTALLATION_BASELINES_DIRECTORY}/${sync.destination}`;
    const currentHash = await tryReadHash(plan.targetRoot, baselinePath);
    if (sync.expectedBaseline.state === "present" ? currentHash !== sync.expectedBaseline.hash : currentHash !== undefined) throw stale(baselinePath);
    addMetadataWrite(operations, files, approvedIds, writeDestinations, baselinePath, sync.content, currentHash);
    records.set(sync.destination, Object.freeze({ ...record, sourcePath: sync.sourcePath, installedHash: sync.nextBaselineHash, baselineHash: sync.nextBaselineHash }));
  }

  const skippedConflicts = [...currentManifest.skippedConflicts];
  for (const decision of plan.decisions) {
    if ((decision.selectedAction === "keep-local" || decision.selectedAction === "skip") && safePath(decision.destination)) {
      skippedConflicts.push({
        destination: decision.destination,
        reason: decision.reason,
        decision: decision.selectedAction === "keep-local" ? "kept-existing" : "skipped",
      });
    }
  }
  const nextManifestResult = installationManifestSchema.safeParse({
    ...currentManifest,
    templateVersion: plan.toVersion,
    files: [...records.values()].sort((left, right) => left.destination.localeCompare(right.destination)),
    skippedConflicts: dedupeSkipped(skippedConflicts),
  });
  if (!nextManifestResult.success) throw new InstallTransactionError("INVALID_PLAN", "The resulting update manifest failed validation.");
  const manifestContent = `${JSON.stringify(nextManifestResult.data, null, 2)}\n`;
  addMetadataWrite(operations, files, approvedIds, writeDestinations, INSTALLATION_MANIFEST_PATH, manifestContent, manifestHash);

  // The shared transaction layer deliberately never invents parent
  // directories. Add every missing ancestor to this exact update transaction
  // so approved incoming assets can safely introduce nested paths.
  const requiredDirectories = new Set<string>();
  for (const operation of operations) {
    const segments = operation.destination.split("/");
    for (let length = 1; length < segments.length; length += 1) {
      requiredDirectories.add(segments.slice(0, length).join("/"));
    }
  }
  const plannedDirectories: InstallOperation[] = [];
  for (const destination of [...requiredDirectories].sort((left, right) => left.split("/").length - right.split("/").length || left.localeCompare(right))) {
    const info = await tryLstat(join(plan.targetRoot, ...destination.split("/")));
    if (info?.isSymbolicLink()) throw new InstallTransactionError("UNSAFE_PATH", "An update parent directory is a symbolic link.", { destination });
    if (info && !info.isDirectory()) throw new InstallTransactionError("PRECONDITION_FAILED", "An update parent path is not a directory.", { destination });
    if (!info) {
      const id = transactionOperationId("directory", plan.planId, destination);
      plannedDirectories.push(Object.freeze({ id, kind: "createDirectory", destination, ownership: "managed", reason: "Required parent directory for an approved update operation.", approval: "not-required" }));
    }
  }
  operations.unshift(...plannedDirectories);

  const expectedApprovals = new Set(plan.operations.map((operation) => operation.id));
  const suppliedApprovals = new Set(approval.operationIds);
  if (suppliedApprovals.size !== approval.operationIds.length || suppliedApprovals.size !== expectedApprovals.size || [...expectedApprovals].some((id) => !suppliedApprovals.has(id))) {
    throw new InstallTransactionError("APPROVAL_MISMATCH", "Approval must match every exact operation in this update plan.");
  }

  const installPlan: InstallPlan = Object.freeze({
    planId: plan.planId, targetRoot: plan.targetRoot, templateId: plan.templateId,
    templateVersion: plan.toVersion, profile: currentManifest.profile, adapters: currentManifest.adapters,
    snapshotFingerprint: plan.planId, git: { kind: "not-repository" as const }, operations: Object.freeze(operations),
    conflicts: Object.freeze([]), manualActions: Object.freeze([]), risk: "medium",
    summary: Object.freeze({ createDirectories: operations.filter((item) => item.kind === "createDirectory").length, createFiles: operations.filter((item) => item.kind === "createFile").length,
      updateFiles: operations.filter((item) => item.kind === "updateFile").length, skipped: 0, conflicts: 0, manualActions: 0 }),
  });
  return applyInstallPlan({ plan: installPlan, files, approvedOperationIds: approvedIds, transactionId });
}

async function tryLstat(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

function validatePlannedFile(operation: PlannedUpdateFile): void {
  if (!operation || !safePath(operation.destination) || !safePath(operation.sourcePath) ||
      operation.ownership !== "managed" || operation.approval !== "required" ||
      !/^[a-f0-9]{64}$/i.test(operation.contentHash) || sha256(operation.content) !== operation.contentHash ||
      !["add", "update", "restore"].includes(operation.action) || Buffer.byteLength(operation.content, "utf8") > 10 * 1024 * 1024 ||
      (operation.action === "update" && !/^[a-f0-9]{64}$/i.test(operation.expectedExistingHash ?? ""))) {
    throw new InstallTransactionError("INVALID_PLAN", "Update operation has invalid path, ownership, content, or precondition data.");
  }
  const expectedId = sha256(JSON.stringify({
    action: operation.action, destination: operation.destination, sourcePath: operation.sourcePath,
    contentHash: operation.contentHash, expectedExistingHash: operation.action === "update" ? operation.expectedExistingHash : undefined,
    ownership: "managed", approval: "required",
  }));
  if (operation.id !== expectedId) throw new InstallTransactionError("INVALID_PLAN", "Update operation identity does not match its content and preconditions.");
}

function verifyPlanIdentity(plan: UpdatePlan): void {
  let identity: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(plan.identity);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Identity must be an object.");
    identity = parsed as Record<string, unknown>;
  }
  catch { throw new InstallTransactionError("INVALID_PLAN", "Update plan identity is not valid JSON."); }
  const operationProjection = plan.operations.map(({ id, destination, action, sourcePath, contentHash, expectedExistingHash, ownership, approval }) => ({
    id, destination, action, sourcePath, contentHash, expectedExistingHash, ownership, approval,
  }));
  const baselineProjection = plan.baselineSyncs.map(({ destination, sourcePath, baselinePath, expectedBaseline, nextBaselineHash }) => ({
    destination, sourcePath, baselinePath, expectedBaseline, nextBaselineHash,
  }));
  const decisionProjection = plan.decisions.map(({ destination, classification, defaultAction, allowedActions, selectedAction, reason }) => ({
    destination, classification, defaultAction, allowedActions, selectedAction, reason,
  }));
  const identityDecisions = Array.isArray(identity.decisions) ? identity.decisions as unknown[] : [];
  if (identity.targetRoot !== plan.targetRoot || identity.templateId !== plan.templateId || identity.fromVersion !== plan.fromVersion || identity.toVersion !== plan.toVersion ||
      JSON.stringify(identity.operations) !== JSON.stringify(operationProjection) || JSON.stringify(identity.baselineSyncs) !== JSON.stringify(baselineProjection) ||
      !Array.isArray(identity.decisions) || identityDecisions.length !== decisionProjection.length ||
      decisionProjection.some((decision, index) => {
        const candidate = identityDecisions[index];
        return typeof candidate !== "object" || candidate === null || Array.isArray(candidate) ||
          Object.keys(decision).some((key) => JSON.stringify((candidate as Record<string, unknown>)[key]) !== JSON.stringify(decision[key as keyof typeof decision]));
      }) ||
      JSON.stringify(identity.preserved) !== JSON.stringify(plan.preserved) || JSON.stringify(identity.skipped) !== JSON.stringify(plan.skipped) ||
      JSON.stringify(identity.requiresReview) !== JSON.stringify(plan.requiresReview) || JSON.stringify(identity.conflicts) !== JSON.stringify(plan.conflicts)) {
    throw new InstallTransactionError("INVALID_PLAN", "Update plan contents do not match their reviewed identity.");
  }
}

function validateBaselineSync(sync: PlannedBaselineSync): void {
  if (!sync || !safePath(sync.destination) || !safePath(sync.sourcePath) ||
      sync.baselinePath !== `${INSTALLATION_BASELINES_DIRECTORY}/${sync.destination}` ||
      sha256(sync.content) !== sync.nextBaselineHash ||
      (sync.expectedBaseline.state === "present" && !/^[a-f0-9]{64}$/i.test(sync.expectedBaseline.hash))) {
    throw new InstallTransactionError("INVALID_PLAN", "Baseline synchronization data is invalid.");
  }
}

function addMetadataWrite(operations: InstallOperation[], files: Record<string, string>, approvals: string[], destinations: Set<string>, destination: string, content: string, oldHash: string | undefined): void {
  if (destinations.has(destination)) throw new InstallTransactionError("INVALID_PLAN", "Update plan contains duplicate destination writes.", { destination });
  destinations.add(destination);
  const contentHash = sha256(content);
  const kind: InstallOperation["kind"] = oldHash ? "updateFile" : "createFile";
  const id = transactionOperationId("metadata", `${destination}:${contentHash}`, destination);
  operations.push(Object.freeze({ id, kind, destination, contentHash, ...(oldHash ? { existingHash: oldHash } : {}), ownership: "managed", reason: "Transactional update metadata synchronization.", approval: "required" }));
  files[destination] = content;
  approvals.push(id);
}

function transactionOperationId(kind: string, sourceId: string, destination: string): string {
  return sha256(`${kind}\0${sourceId}\0${destination}`);
}

async function readHash(root: string, path: string): Promise<string> {
  const reader = await createSafeFileReader(root);
  return (await reader.read(path, 10 * 1024 * 1024)).sha256;
}

async function tryReadHash(root: string, path: string): Promise<string | undefined> {
  try { return await readHash(root, path); }
  catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "NOT_FOUND") return undefined;
    throw error;
  }
}

function stale(path: string): InstallTransactionError {
  return new InstallTransactionError("PRECONDITION_FAILED", "Update state changed after planning; no files were changed.", { destination: path });
}

function dedupeSkipped(items: InstallationManifest["skippedConflicts"]): InstallationManifest["skippedConflicts"] {
  const byPath = new Map<string, InstallationManifest["skippedConflicts"][number]>();
  for (const item of items) byPath.set(item.destination.toLocaleLowerCase("en-US"), item);
  return [...byPath.values()].sort((left, right) => left.destination.localeCompare(right.destination));
}
