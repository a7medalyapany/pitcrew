export type UpdateFileState =
  | "present"
  | "missing"
  | "unreadable"
  | "unsupported"
  | "unsafe-path"
  | "wrong-type";

export type UpdateClassification =
  | "upstream-only"
  | "local-only"
  | "both-changed"
  | "unchanged"
  | "converged"
  | "missing"
  | "upstream-removed"
  | "baseline-unavailable"
  | "ownership-protected"
  | "uninspectable";

export type UpdateAction =
  | "update"
  | "keep-local"
  | "skip"
  | "restore"
  | "review"
  | "sync-baseline"
  | "none";

export type UpdateBaselineState = "verified" | "missing" | "invalid" | "not-applicable";

export interface UpdateFileInput {
  readonly destination: string;
  readonly ownership: "managed" | "shared-entrypoint" | "user-config";
  readonly baselineHash: string | undefined;
  readonly currentHash: string | undefined;
  readonly incomingHash: string | undefined;
  readonly localState: UpdateFileState;
  readonly baselineState: UpdateBaselineState;
  readonly incomingPresent: boolean;
}

export interface UpdateFileDecision {
  readonly destination: string;
  readonly classification: UpdateClassification;
  readonly defaultAction: UpdateAction;
  readonly allowedActions: readonly UpdateAction[];
  readonly reason: string;
}

export interface PlannedUpdateDecision extends UpdateFileDecision {
  readonly selectedAction: UpdateAction;
}

export interface UpdateClassificationResult {
  readonly decisions: readonly UpdateFileDecision[];
  readonly summary: Readonly<Record<UpdateClassification, number>>;
}

export interface InspectedUpdateFile extends UpdateFileInput {
  readonly decision: UpdateFileDecision;
  readonly incomingContent?: string;
}

export interface UpdateInspection {
  readonly targetRoot: string;
  readonly templateId: string;
  readonly currentTemplateVersion: string;
  readonly incomingTemplateVersion: string;
  readonly files: readonly InspectedUpdateFile[];
  readonly summary: Readonly<Record<UpdateClassification, number>>;
}

export interface PlannedUpdateFile {
  readonly destination: string;
  readonly action: "update" | "restore";
  readonly content: string;
  readonly expectedExistingHash?: string;
  readonly ownership: "managed" | "shared-entrypoint" | "user-config";
}

export interface PlannedBaselineSync {
  /** Original managed destination, e.g. AGENTS.md */
  readonly destination: string;
  /** Canonical baseline storage path. */
  readonly baselinePath: string;
  /** Baseline state observed during inspection, rechecked before execution. */
  readonly expectedBaseline:
    | { readonly state: "present"; readonly hash: string }
    | { readonly state: "missing" };
  /** Hash of the incoming upstream content. */
  readonly nextBaselineHash: string;
  /** Incoming upstream content to become the new stored baseline. */
  readonly content: string;
}

export interface UpdatePlan {
  readonly targetRoot: string;
  readonly templateId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly decisions: readonly PlannedUpdateDecision[];
  readonly operations: readonly PlannedUpdateFile[];
  readonly baselineSyncs: readonly PlannedBaselineSync[];
  readonly preserved: readonly string[];
  readonly skipped: readonly string[];
  readonly requiresReview: readonly string[];
}
