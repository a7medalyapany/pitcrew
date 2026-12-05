import type {
  UpdateClassification,
  UpdateFileDecision,
  UpdateFileInput,
  UpdateFileState,
  UpdateClassificationResult,
} from "./types.js";

const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const UNINSPECTABLE_STATES = new Set<UpdateFileState>([
  "unreadable", "unsupported", "unsafe-path", "wrong-type",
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

  if (UNINSPECTABLE_STATES.has(input.localState)) {
    return uninspectable(input, "The installed path could not be inspected safely. No automatic changes are allowed.");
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

  // Shared entrypoints and user configuration are user-controlled.
  // Never apply managed-file three-way update or baseline-sync semantics.
  if (input.ownership !== "managed") {
    return decision(
      input,
      "ownership-protected",
      "keep-local",
      ["keep-local", "skip", "review"],
      "This file is user-controlled and cannot be automatically replaced or baseline-synchronized.",
    );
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
    const key = input.destination.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate or case-colliding update destination: ${input.destination}`);
    seen.add(key);
    return classifyUpdateFile(input);
  });

  const summary: Record<UpdateClassification, number> = {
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
