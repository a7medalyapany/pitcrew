import type {
  UpdateClassification,
  UpdateFileDecision,
  UpdateFileInput,
  UpdateFileState,
  UpdateClassificationResult,
} from "./types.js";

const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const UNINSPECTABLE_STATES = new Set<UpdateFileState>([
  "unreadable", "unsupported", "unsafe-path", "case-collision", "wrong-type",
]);

function isValidHash(value: string | undefined): value is string {
  return value !== undefined && SHA256_PATTERN.test(value);
}

function decision(
  input: UpdateFileInput,
  classification: UpdateClassification,
  defaultAction: UpdateFileDecision["defaultAction"],
  allowedActions: readonly UpdateFileDecision["defaultAction"][],
  reason: string,
): UpdateFileDecision {
  return Object.freeze({
    destination: input.destination,
    classification,
    defaultAction,
    allowedActions: Object.freeze([...allowedActions]),
    reason,
  });
}

function uninspectable(input: UpdateFileInput, reason: string): UpdateFileDecision {
  return decision(input, "uninspectable", "review", ["review", "skip"], reason);
}

export function classifyUpdateFile(input: UpdateFileInput): UpdateFileDecision {
  if (
    (!input.incomingPresent && input.incomingHash !== undefined) ||
    (input.incomingPresent && !isValidHash(input.incomingHash))
  ) {
    return uninspectable(input, "Incoming file metadata is inconsistent or its content hash is invalid.");
  }

  if (
    input.incomingOnly && input.ownership === "unmanaged" && input.incomingOwnership === "managed" &&
    (input.localState === "case-collision" || input.localState === "ancestor-conflict" || input.localState === "wrong-type")
  ) {
    return decision(
      input,
      "destination-conflict",
      "keep-local",
      ["keep-local", "skip", "review"],
      "The destination is occupied by an existing path, an incompatible parent, or a case-insensitive path collision and is preserved as user-owned content.",
    );
  }

  if (UNINSPECTABLE_STATES.has(input.localState)) {
    return uninspectable(input, "The installed path could not be inspected safely. No automatic changes are allowed.");
  }

  if (input.incomingOnly) {
    if (input.ownership !== "unmanaged") {
      return uninspectable(input, "An incoming-only asset must not claim existing installation ownership.");
    }
    if (input.incomingOwnership !== "managed") {
      return decision(
        input,
        "ownership-protected",
        "keep-local",
        ["keep-local", "skip", "review"],
        "Incoming shared, user-configured, or user-owned assets are not automatically installed or restored.",
      );
    }
    if (input.localState !== "missing") {
      return decision(
        input,
        "destination-conflict",
        "keep-local",
        ["keep-local", "skip", "review"],
        "The destination already exists without Pitcrew ownership and is preserved as user-owned content.",
      );
    }
    return decision(
      input,
      "incoming-only",
      "add",
      ["add", "skip"],
      "This managed asset is new and its destination is absent. Adding it requires exact destination approval at execution.",
    );
  }

  // Preserve user-controlled files even when their local path is missing.
  // In particular, missing shared entrypoints and user configuration are
  // never automatically restored by an update.
  if (input.ownership !== "managed" || (input.incomingPresent && input.incomingOwnership !== undefined && input.incomingOwnership !== "managed")) {
    return decision(
      input,
      "ownership-protected",
      "keep-local",
      ["keep-local", "skip", "review"],
      "This file is user-controlled and cannot be automatically replaced, restored, or baseline-synchronized.",
    );
  }

  if (input.localState === "missing") {
    return input.incomingPresent
      ? decision(input, "missing", "skip", ["restore", "skip", "review"],
          "The installed file is missing. Restoration requires an explicit decision.")
      : decision(input, "missing", "skip", ["skip", "review"],
          "The installed file is missing and no upstream replacement is available.");
  }

  if (input.localState !== "present" || !isValidHash(input.currentHash)) {
    return uninspectable(input, "The local file state or content hash is invalid. No automatic changes are allowed.");
  }

  if (!input.incomingPresent) {
    return decision(input, "upstream-removed", "keep-local", ["keep-local", "skip", "review"],
      "The file no longer exists upstream. The local file is preserved.");
  }

  const currentHash = input.currentHash.toLowerCase();
  const incomingHash = input.incomingHash!.toLowerCase();

  // If all three versions match, the installation is already fully in sync.
  // Do not rewrite baseline metadata or create a transaction for a no-op.
  if (
    currentHash === incomingHash &&
    input.baselineState === "verified" &&
    isValidHash(input.baselineHash) &&
    input.baselineHash.toLowerCase() === incomingHash
  ) {
    return decision(
      input,
      "unchanged",
      "none",
      ["none"],
      "Local, baseline, and upstream content are identical.",
    );
  }

  // A genuinely missing baseline can be recreated when local bytes already
  // match upstream. Invalid or unsafe baseline state must never be overwritten.
  if (currentHash === incomingHash && input.baselineState === "missing") {
    return decision(
      input,
      "converged",
      "sync-baseline",
      ["sync-baseline", "keep-local", "skip"],
      "Local content matches upstream and the recorded baseline is missing. Only baseline metadata needs to be recreated.",
    );
  }

  if (currentHash === incomingHash && input.baselineState === "verified") {
    return decision(
      input,
      "converged",
      "sync-baseline",
      ["sync-baseline", "keep-local", "skip"],
      "Local content already matches upstream. Only the recorded baseline needs to advance.",
    );
  }

  if (input.baselineState !== "verified" || !isValidHash(input.baselineHash)) {
    return decision(input, "baseline-unavailable", "review", ["review", "keep-local", "skip"],
      "The recorded baseline is missing, invalid, or unavailable. Replacement is not safe.");
  }

  const baselineHash = input.baselineHash.toLowerCase();
  const localChanged = currentHash !== baselineHash;
  const upstreamChanged = incomingHash !== baselineHash;
  if (!localChanged && !upstreamChanged) {
    return decision(input, "unchanged", "none", ["none"],
      "Neither local nor upstream content has changed.");
  }
  if (!localChanged && upstreamChanged) {
    return decision(input, "upstream-only", "update", ["update", "skip"],
      "Only upstream content changed. The local file can be updated safely.");
  }
  if (localChanged && !upstreamChanged) {
    return decision(input, "local-only", "keep-local", ["keep-local", "skip"],
      "Only local content changed. The local version is preserved.");
  }
  return decision(input, "both-changed", "keep-local", ["keep-local", "update", "skip", "review"],
    "Both local and upstream content changed. Choose which version to keep.");
}

export function classifyUpdate(inputs: readonly UpdateFileInput[]): UpdateClassificationResult {
  const seen = new Set<string>();
  const decisions = inputs.map((input) => {
    const key = input.destination.toLocaleLowerCase("en-US");
    if (seen.has(key)) throw new Error(`Duplicate or case-colliding update destination: ${input.destination}`);
    seen.add(key);
    return classifyUpdateFile(input);
  });

  const summary: Record<UpdateClassification, number> = {
    "incoming-only": 0,
    "destination-conflict": 0,
    "upstream-only": 0,
    "local-only": 0,
    "both-changed": 0,
    unchanged: 0,
    converged: 0,
    missing: 0,
    "upstream-removed": 0,
    "baseline-unavailable": 0,
    "ownership-protected": 0,
    uninspectable: 0,
  };
  for (const item of decisions) summary[item.classification] += 1;

  return Object.freeze({
    decisions: Object.freeze(decisions),
    summary: Object.freeze(summary),
  });
}
