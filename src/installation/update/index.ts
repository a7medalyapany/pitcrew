export { classifyUpdate, classifyUpdateFile } from "./classify-update.js";
export { inspectUpdate, UpdateInspectionError } from "./inspect-update.js";
export { planUpdate } from "./plan-update.js";
export type { PlanUpdateOptions } from "./plan-update.js";

export type {
  InspectedUpdateFile,
  PlannedUpdateFile,
  UpdateAction,
  UpdateClassification,
  UpdateClassificationResult,
  UpdateFileDecision,
  UpdateFileInput,
  UpdateFileState,
  UpdateInspection,
  UpdatePlan,
} from "./types.js";
