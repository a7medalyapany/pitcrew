import type {
  PlannedUpdateDecision,
  UpdateAction,
  UpdateInspection,
  UpdatePlan,
} from "./types.js";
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
    } else if (
      action === "update" ||
      action === "restore" ||
      action === "sync-baseline"
    ) {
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
    preserved: Object.freeze(preserved),
    skipped: Object.freeze(skipped),
    requiresReview: Object.freeze(requiresReview),
  });
}
