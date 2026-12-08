export type UpdateFileState =
  | "present"
  | "missing"
  | "unreadable"
  | "unsupported"
  | "unsafe-path"
  | "case-collision"
  | "ancestor-conflict"
  | "wrong-type";

export type UpdateClassification =
  | "incoming-only"
  | "destination-conflict"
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
  | "add"
  | "update"
  | "keep-local"
  | "skip"
  | "restore"
  | "review"
  | "sync-baseline"
  | "none";

export type UpdateBaselineState = "verified" | "missing" | "invalid" | "not-applicable";

export type UpdateOwnership = "managed" | "shared-entrypoint" | "user-config" | "user-owned" | "unmanaged";
export type IncomingUpdateOwnership = Exclude<UpdateOwnership, "unmanaged">;

export interface UpdateFileInput {
  readonly destination: string;
  /** Ownership recorded by the installed manifest, or `unmanaged` if absent. */
  readonly ownership: UpdateOwnership;
  /** Ownership declared by the incoming template, when an incoming asset exists. */
  readonly incomingOwnership?: IncomingUpdateOwnership;
  /** True when no manifest record exists for this destination. */
  readonly incomingOnly: boolean;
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
  /** Canonical template source path used for the next manifest record. */
  readonly incomingSourcePath?: string;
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
  /** Stable operation identity, bound to destination, action, and content hash. */
  readonly id: string;
  readonly destination: string;
  readonly action: "add" | "update" | "restore";
  readonly content: string;
  readonly contentHash: string;
  readonly sourcePath: string;
  readonly expectedExistingHash?: string;
  readonly ownership: "managed";
  /** Applying any update operation requires exact destination approval. */
  readonly approval: "required";
}

export interface PlannedBaselineSync {
  /** Original managed destination, e.g. AGENTS.md */
  readonly destination: string;
  /** Canonical incoming template source for the next manifest record. */
  readonly sourcePath: string;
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
  /** Deterministic identity of the complete read-only plan; this is not approval. */
  readonly planId: string;
  /** Canonical serialized identity payload, retained so execution can verify plan integrity. */
  readonly identity: string;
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
  readonly conflicts: readonly string[];
}
