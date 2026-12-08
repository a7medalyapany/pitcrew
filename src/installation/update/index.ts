export { classifyUpdate, classifyUpdateFile } from "./classify-update.js";
export { inspectUpdate, UpdateInspectionError } from "./inspect-update.js";
export { planUpdate } from "./plan-update.js";
export type { PlanUpdateOptions } from "./plan-update.js";
export { applyUpdatePlan } from "./apply-update-plan.js";
export type { ApplyUpdatePlanInput } from "./apply-update-plan.js";

export type {
  IncomingUpdateOwnership,
  InspectedUpdateFile,
  PlannedUpdateFile,
  UpdateAction,
  UpdateClassification,
  UpdateClassificationResult,
  UpdateFileDecision,
  UpdateFileInput,
  UpdateFileState,
  UpdateOwnership,
  UpdateInspection,
  UpdatePlan,
} from "./types.js";
