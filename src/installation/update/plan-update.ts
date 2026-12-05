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

  const decisions = inspection.files.map((file): PlannedUpdateDecision => {
    const requested = options.choices?.[file.destination];
    const action = requested ?? file.decision.defaultAction;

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
      if (file.ownership !== "managed") {
        throw new Error(
          `Baseline sync is not allowed for non-managed file ${file.destination}.`,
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
        file.incomingHash === undefined
      ) {
        throw new Error(
          `Incoming content is unavailable for ${file.destination}.`,
        );
      }

      const nextBaselineHash = sha256(file.incomingContent);

      if (nextBaselineHash !== file.incomingHash) {
        throw new Error(
          `Incoming content hash does not match inspection for ${file.destination}.`,
        );
      }

      baselineSyncs.push(
        Object.freeze({
          destination: file.destination,
          baselinePath: `${BASELINES_DIRECTORY}/${file.destination}`,
          expectedBaseline,
          nextBaselineHash,
          content: file.incomingContent,
        }),
      );
    } else if (action === "update" || action === "restore") {
      if (file.incomingContent === undefined) {
        throw new Error(
          `Incoming content is unavailable for ${file.destination}.`,
        );
      }

      operations.push(
        Object.freeze({
          destination: file.destination,
          action,
          content: file.incomingContent,
          ...(file.localState === "present" && file.currentHash
            ? { expectedExistingHash: file.currentHash }
            : {}),
          ownership: file.ownership,
        }),
      );
    }

    return Object.freeze({
      ...file.decision,
      selectedAction: action,
    });
  });

  return Object.freeze({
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
  });
}
