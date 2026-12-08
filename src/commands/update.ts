import { createInterface } from "node:readline/promises";
import { basename } from "node:path";
import { projectConfigSchema } from "../config/schema.js";
import { inspectTarget } from "../inspection/inspect-target.js";
import { createSafeFileReader } from "../inspection/read-safe-file.js";
import { inspectInstallationState } from "../installation/manifest/storage.js";
import { applyUpdatePlan, inspectUpdate, planUpdate } from "../installation/update/index.js";
import type { UpdateAction, UpdateInspection, UpdatePlan } from "../installation/update/types.js";
import { loadBundledTemplate } from "../templates/bundled.js";
import { renderTemplate } from "../templates/renderer/renderer.js";
import type { TemplatePlatform } from "../templates/index/types.js";

export class UpdateCommandError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "NOT_INSTALLED" | "INCOMPLETE_INSTALLATION" | "INVALID_CONFIGURATION" | "APPROVAL_MISMATCH", message: string) {
    super(message);
    this.name = "UpdateCommandError";
  }
}

export interface PrepareUpdateOptions {
  readonly targetPath?: string;
  readonly cwd?: string;
  readonly force?: boolean;
}

export interface PreparedUpdate {
  readonly targetRoot: string;
  readonly inspection: UpdateInspection;
  readonly plan: UpdatePlan;
  readonly requiredApprovalPaths: readonly string[];
  readonly unresolved: readonly string[];
}

export async function prepareUpdate(options: PrepareUpdateOptions = {}): Promise<PreparedUpdate> {
  const target = await inspectTarget(options.targetPath ?? ".", options.cwd ? { cwd: options.cwd } : {});
  const targetRoot = target.target.canonicalPath;
  const state = await inspectInstallationState(targetRoot);
  if (state.status === "not-installed") throw new UpdateCommandError("NOT_INSTALLED", "Pitcrew is not installed in this project.");
  if (state.status === "incomplete") throw new UpdateCommandError("INCOMPLETE_INSTALLATION", "Pitcrew metadata exists but the installation manifest is missing.");

  const reader = await createSafeFileReader(targetRoot);
  let config: ReturnType<typeof projectConfigSchema.parse>;
  try {
    const contents = await reader.read(".agent-workflow/config.json", 1024 * 1024);
    config = projectConfigSchema.parse(JSON.parse(contents.content.toString("utf8")) as unknown);
  } catch {
    throw new UpdateCommandError("INVALID_CONFIGURATION", "The installed project configuration is missing, invalid, or unsafe to read. No files were changed.");
  }

  const { template, index, sources } = await loadBundledTemplate();
  const platform: TemplatePlatform = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
  const rendered = renderTemplate({
    template,
    index,
    profile: state.manifest.profile,
    platform,
    project: { name: config.project?.name ?? (basename(targetRoot) || "Project"), summary: config.project?.summary ?? "" },
    sources,
    adapters: [...state.manifest.adapters],
  });
  const inspection = await inspectUpdate(targetRoot, rendered);
  const choices: Record<string, UpdateAction> = Object.create(null) as Record<string, UpdateAction>;
  const unresolved: string[] = [];
  for (const file of inspection.files) {
    if (file.decision.defaultAction === "review") {
      choices[file.destination] = "skip";
      unresolved.push(file.destination);
    } else if (options.force && file.decision.classification === "both-changed" && file.decision.allowedActions.includes("update")) {
      choices[file.destination] = "update";
    }
  }
  const plan = planUpdate(inspection, { choices });
  return Object.freeze({
    targetRoot,
    inspection,
    plan,
    requiredApprovalPaths: Object.freeze(plan.operations.map((item) => item.destination).sort(comparePath)),
    unresolved: Object.freeze(unresolved.sort(comparePath)),
  });
}

export async function applyPreparedUpdate(prepared: PreparedUpdate, approvedPaths: readonly string[]) {
  const unique = new Set(approvedPaths);
  if (unique.size !== approvedPaths.length) throw new UpdateCommandError("APPROVAL_MISMATCH", "The approval list contains duplicate paths.");
  const required = new Set(prepared.requiredApprovalPaths);
  const missing = [...required].filter((path) => !unique.has(path));
  const unexpected = [...unique].filter((path) => !required.has(path));
  if (missing.length || unexpected.length) {
    throw new UpdateCommandError("APPROVAL_MISMATCH", [
      ...(missing.length ? [`Missing explicit approval for: ${missing.join(", ")}.`] : []),
      ...(unexpected.length ? [`Approval does not match a writable operation: ${unexpected.join(", ")}.`] : []),
    ].join(" "));
  }
  return applyUpdatePlan({
    plan: prepared.plan,
    approval: { planId: prepared.plan.planId, operationIds: prepared.plan.operations.map((item) => item.id) },
  });
}

export async function runInteractiveUpdate(prepared: PreparedUpdate, input = process.stdin, output = process.stdout): Promise<{ readonly prepared: PreparedUpdate; readonly approvedPaths: readonly string[] }> {
  if (!input.isTTY || !output.isTTY) return { prepared, approvedPaths: [] };
  const readline = createInterface({ input, output });
  try {
    const choices: Record<string, UpdateAction> = Object.create(null) as Record<string, UpdateAction>;
    for (const decision of prepared.plan.decisions) {
      if (decision.classification === "both-changed" && decision.allowedActions.includes("update")) {
        const answer = (await readline.question(`\n${decision.destination} changed locally and upstream. [k]eep local, [r]eplace with upstream, [s]kip: `)).trim().toLowerCase();
        choices[decision.destination] = answer === "r" ? "update" : answer === "s" ? "skip" : "keep-local";
      }
    }
    const conflictDecisions = planUpdate(prepared.inspection, { choices });
    for (const operation of conflictDecisions.operations) {
      const path = operation.destination;
      const answer = (await readline.question(`Apply approved update to ${path}? [y/N] `)).trim().toLowerCase();
      if (answer !== "y" && answer !== "yes") choices[path] = "skip";
    }
    const plan = planUpdate(prepared.inspection, { choices });
    const reviewed = Object.freeze({
      ...prepared,
      plan,
      requiredApprovalPaths: Object.freeze(plan.operations.map((item) => item.destination).sort(comparePath)),
    });
    return { prepared: reviewed, approvedPaths: reviewed.requiredApprovalPaths };
  } finally {
    readline.close();
  }
}

export function formatUpdatePreview(prepared: PreparedUpdate, json = false): string {
  if (json) return JSON.stringify({
    root: prepared.targetRoot,
    planId: prepared.plan.planId,
    fromVersion: prepared.plan.fromVersion,
    toVersion: prepared.plan.toVersion,
    decisions: prepared.plan.decisions,
    requiredApprovalPaths: prepared.requiredApprovalPaths,
    unresolved: prepared.unresolved,
  }, null, 2);
  const lines = [
    `Update preview (${prepared.plan.fromVersion} → ${prepared.plan.toVersion})`,
    `  Plan: ${prepared.plan.planId}`,
    ...prepared.plan.decisions.map((item) => `  ${item.selectedAction.padEnd(13)} ${item.destination}${item.classification === "both-changed" ? " (local and upstream changed)" : ""}`),
  ];
  if (prepared.plan.decisions.length === 0) lines.push("  No managed files are available to compare.");
  if (prepared.unresolved.length) lines.push("\nSkipped for manual review:", ...prepared.unresolved.map((path) => `  ${path}`));
  if (prepared.requiredApprovalPaths.length) lines.push("\nExact destination approval is required for every write:", ...prepared.requiredApprovalPaths.map((path) => `  --approve ${path}`));
  else lines.push("\nNo file writes are proposed.");
  return lines.join("\n");
}

function comparePath(left: string, right: string): number {
  const a = left.toLocaleLowerCase("en-US");
  const b = right.toLocaleLowerCase("en-US");
  return a < b ? -1 : a > b ? 1 : 0;
}
