import { createHash } from "node:crypto";
import type {
  PlannedBaselineSync,
  PlannedUpdateDecision,
  UpdateAction,
  UpdateInspection,
  UpdatePlan,
} from "./types.js";

const BASELINES_DIRECTORY = ".agent-workflow/baselines";

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function isValidHash(value: string | undefined): value is string {
  return value !== undefined && /^[a-f0-9]{64}$/i.test(value);
}

function comparePath(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export interface PlanUpdateOptions {
  /** Explicit per-destination decisions. Unspecified files use their safe default. */
  readonly choices?: Readonly<Record<string, UpdateAction>>;
}

/** Build a deterministic, write-free update plan from an inspection result. */
export function planUpdate(
  inspection: UpdateInspection,
  options: PlanUpdateOptions = {},
): UpdatePlan {
  const operations: UpdatePlan["operations"][number][] = [];
  const baselineSyncs: PlannedBaselineSync[] = [];
  const preserved: string[] = [];
  const skipped: string[] = [];
  const requiresReview: string[] = [];
  const conflicts: string[] = [];

  const orderedFiles = [...inspection.files].sort((left, right) => comparePath(left.destination, right.destination));
  const knownDestinations = new Set<string>();
  const uniquePathKeys = new Set<string>();
  for (const file of orderedFiles) {
    const key = file.destination.toLocaleLowerCase("en-US");
    if (file.decision.destination !== file.destination) {
      throw new Error(`Update decision destination does not match its inspected file: ${file.destination}`);
    }
    if (uniquePathKeys.has(key)) throw new Error(`Duplicate or case-colliding update destination: ${file.destination}`);
    uniquePathKeys.add(key);
    knownDestinations.add(file.destination);
  }
  for (const destination of Object.keys(options.choices ?? {})) {
    if (!knownDestinations.has(destination)) {
      throw new Error(`A choice was supplied for an unknown update destination: ${destination}.`);
    }
  }

  const decisions = orderedFiles.map((file): PlannedUpdateDecision => {
    const requested = options.choices && Object.hasOwn(options.choices, file.destination)
      ? options.choices[file.destination]
      : undefined;
    const action = requested ?? file.decision.defaultAction;

    if (file.decision.classification === "destination-conflict") conflicts.push(file.destination);

    if (!file.decision.allowedActions.includes(action)) {
      throw new Error(
        `Action "${action}" is not allowed for ${file.destination}.`,
      );
    }

    if (action === "review") {
      requiresReview.push(file.destination);
    } else if (action === "skip") {
      skipped.push(file.destination);
    } else if (action === "keep-local") {
      preserved.push(file.destination);
    } else if (action === "sync-baseline") {
      if (
        file.incomingOnly ||
        file.ownership !== "managed" ||
        file.incomingOwnership !== "managed" ||
        !file.incomingPresent ||
        file.localState !== "present" ||
        (file.baselineState !== "verified" && file.baselineState !== "missing") ||
        !isValidHash(file.currentHash) ||
        !isValidHash(file.incomingHash) ||
        file.currentHash.toLowerCase() !== file.incomingHash.toLowerCase() ||
        (file.baselineState === "verified" && !isValidHash(file.baselineHash))
      ) {
        throw new Error(
          `Baseline sync preconditions are not satisfied for ${file.destination}.`,
        );
      }

      let expectedBaseline: PlannedBaselineSync["expectedBaseline"];

      if (file.baselineState === "verified") {
        const baselineHash = file.baselineHash;

        if (baselineHash === undefined) {
          throw new Error(
            `A verified baseline hash is required to sync ${file.destination}.`,
          );
        }

        expectedBaseline = {
          state: "present",
          hash: baselineHash,
        };
      } else if (file.baselineState === "missing") {
        expectedBaseline = { state: "missing" };
      } else {
        throw new Error(
          `A verified or missing baseline is required to sync ${file.destination}.`,
        );
      }

      if (
        file.incomingContent === undefined ||
        !isValidHash(file.incomingHash)
      ) {
        throw new Error(
          `Incoming content is unavailable for ${file.destination}.`,
        );
      }
      if (file.incomingSourcePath === undefined) {
        throw new Error(`Incoming source path is unavailable for ${file.destination}.`);
      }

      const nextBaselineHash = sha256(file.incomingContent);

      if (nextBaselineHash !== file.incomingHash.toLowerCase()) {
        throw new Error(
          `Incoming content hash does not match inspection for ${file.destination}.`,
        );
      }

      baselineSyncs.push(
        Object.freeze({
          destination: file.destination,
          sourcePath: file.incomingSourcePath,
          baselinePath: `${BASELINES_DIRECTORY}/${file.destination}`,
          expectedBaseline,
          nextBaselineHash,
          content: file.incomingContent,
        }),
      );
    } else if (action === "add" || action === "update" || action === "restore") {
      if (file.incomingContent === undefined) {
        throw new Error(
          `Incoming content is unavailable for ${file.destination}.`,
        );
      }
      if (file.incomingSourcePath === undefined) {
        throw new Error(`Incoming source path is unavailable for ${file.destination}.`);
      }

      if (
        action === "add" &&
        (!file.incomingOnly || file.decision.classification !== "incoming-only" || file.ownership !== "unmanaged" || file.incomingOwnership !== "managed" || file.localState !== "missing" || !file.incomingPresent)
      ) {
        throw new Error(`Add is not allowed for ${file.destination}; only an absent incoming managed asset may be added.`);
      }
      if (
        action !== "add" &&
        (
          file.incomingOnly ||
          file.ownership !== "managed" ||
          file.incomingOwnership !== "managed" ||
          !file.incomingPresent
        )
      ) {
        throw new Error(`A non-managed or incoming-only destination cannot be ${action === "restore" ? "restored" : "updated"}: ${file.destination}.`);
      }
      if (
        action === "update" &&
        (
          (file.decision.classification !== "upstream-only" && file.decision.classification !== "both-changed") ||
          file.localState !== "present" ||
          !isValidHash(file.currentHash) ||
          file.baselineState !== "verified" ||
          !isValidHash(file.baselineHash)
        )
      ) {
        throw new Error(`Update preconditions are not satisfied for ${file.destination}.`);
      }
      if (action === "restore" && (file.decision.classification !== "missing" || file.localState !== "missing")) {
        throw new Error(`Restore preconditions are not satisfied for ${file.destination}.`);
      }

      const contentHash = sha256(file.incomingContent);
      if (!isValidHash(file.incomingHash) || contentHash !== file.incomingHash.toLowerCase()) {
        throw new Error(`Incoming content hash does not match inspection for ${file.destination}.`);
      }

      const operationIdentity = {
        action,
        destination: file.destination,
        sourcePath: file.incomingSourcePath,
        contentHash,
        expectedExistingHash: action === "update" ? file.currentHash : undefined,
        ownership: "managed",
        approval: "required" as const,
      };

      operations.push(
        Object.freeze({
          id: sha256(JSON.stringify(operationIdentity)),
          destination: file.destination,
          action,
          content: file.incomingContent,
          contentHash,
          sourcePath: file.incomingSourcePath,
          ...(file.localState === "present" && file.currentHash
            ? { expectedExistingHash: file.currentHash }
            : {}),
          ownership: "managed",
          approval: "required" as const,
        }),
      );
    }

    return Object.freeze({
      ...file.decision,
      selectedAction: action,
    });
  });

  const planIdentity = {
    targetRoot: inspection.targetRoot,
    templateId: inspection.templateId,
    fromVersion: inspection.currentTemplateVersion,
    toVersion: inspection.incomingTemplateVersion,
    decisions: decisions.map(({ destination, classification, defaultAction, allowedActions, selectedAction, reason }, index) => {
      const file = orderedFiles[index]!;
      return {
        destination,
        classification,
        defaultAction,
        allowedActions,
        selectedAction,
        reason,
        ownership: file.ownership,
        incomingOwnership: file.incomingOwnership,
        incomingSourcePath: file.incomingSourcePath,
        incomingOnly: file.incomingOnly,
        localState: file.localState,
        currentHash: file.currentHash,
        baselineState: file.baselineState,
        baselineHash: file.baselineHash,
        incomingHash: file.incomingHash,
      };
    }),
    operations: operations.map(({ id, destination, action, sourcePath, contentHash, expectedExistingHash, ownership, approval }) => ({
      id,
      destination,
      action,
      sourcePath,
      contentHash,
      expectedExistingHash,
      ownership,
      approval,
    })),
    baselineSyncs: baselineSyncs.map(({ destination, sourcePath, baselinePath, expectedBaseline, nextBaselineHash }) => ({
      destination,
      sourcePath,
      baselinePath,
      expectedBaseline,
      nextBaselineHash,
    })),
    preserved,
    skipped,
    requiresReview,
    conflicts,
  };

  const identity = JSON.stringify(planIdentity);
  return Object.freeze({
    planId: sha256(identity),
    identity,
    targetRoot: inspection.targetRoot,
    templateId: inspection.templateId,
    fromVersion: inspection.currentTemplateVersion,
    toVersion: inspection.incomingTemplateVersion,
    decisions: Object.freeze(decisions),
    operations: Object.freeze(operations),
    baselineSyncs: Object.freeze(baselineSyncs),
    preserved: Object.freeze(preserved),
    skipped: Object.freeze(skipped),
    requiresReview: Object.freeze(requiresReview),
    conflicts: Object.freeze(conflicts),
  });
}
