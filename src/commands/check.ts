import { checkInstallation } from "../inspection/installation-check.js";
import type {
  InstallationCheckReport,
  InstallationCheckStatus,
} from "../inspection/installation-check.js";
import { TargetInspectionError } from "../inspection/errors.js";
import { ManifestStorageError } from "../installation/manifest/storage.js";
import { resolveTargetPath } from "../inspection/target-path.js";

export interface CheckCommandOptions {
  readonly targetPath?: string;
  readonly cwd?: string;
}

export interface CheckCommandResult {
  readonly report: InstallationCheckReport;
  readonly exitCode: 0 | 2 | 3;
}

export type CheckCommandFailure = Readonly<{
  kind: "error";
  exitCode: 1 | 4;
  code: string;
  message: string;
}>;

export type CheckCommandOutcome =
  | Readonly<{ kind: "report"; result: CheckCommandResult }>
  | CheckCommandFailure;

/**
 * Inspect a project's Pitcrew installation without modifying the project.
 *
 * This command deliberately avoids inspectTarget(), because that function
 * also inspects Git state. `check` needs only the canonical project path.
 */
export async function runCheck(
  options: CheckCommandOptions = {},
): Promise<CheckCommandOutcome> {
  try {
    const target = await resolveTargetPath(
      options.targetPath ?? ".",
      options.cwd,
    );

    const report = await checkInstallation(target.canonicalPath);

    return Object.freeze({
      kind: "report",
      result: Object.freeze({
        report,
        exitCode: getCheckExitCode(report.status),
      }),
    });
  } catch (error) {
    if (error instanceof TargetInspectionError) {
      return Object.freeze({
        kind: "error",
        exitCode: 1,
        code: error.code,
        message: error.message,
      });
    }

    if (error instanceof ManifestStorageError) {
      return Object.freeze({
        kind: "error",
        exitCode: 1,
        code: error.code,
        message: "Pitcrew installation metadata could not be inspected safely.",
      });
    }

    if (isExpectedFilesystemError(error)) {
      return Object.freeze({
        kind: "error",
        exitCode: 1,
        code: "FILESYSTEM_ERROR",
        message:
          "The target could not be inspected because of a filesystem error.",
      });
    }

    // Do not expose internal exception messages or stack traces.
    return Object.freeze({
      kind: "error",
      exitCode: 4,
      code: "INTERNAL_ERROR",
      message:
        "An unexpected internal error occurred while checking the installation.",
    });
  }
}

export function getCheckExitCode(status: InstallationCheckStatus): 0 | 2 | 3 {
  switch (status) {
    case "healthy":
      return 0;
    case "attention-required":
    case "incomplete":
    case "not-installed":
      return 2;
    case "invalid":
      return 3;
  }
}

/** Format a complete inspection report for terminal or machine consumption. */
export function formatCheckReport(
  report: InstallationCheckReport,
  json = false,
): string {
  if (json) {
    return JSON.stringify(report, null, 2);
  }

  const lines = [
    `Pitcrew installation check: ${formatStatus(report.status)}`,
    `  Project: ${report.root}`,
    "",
    `Files (${report.files.length})`,
  ];

  if (report.files.length === 0) {
    lines.push("  No recorded installation files to inspect.");
  } else {
    for (const file of report.files) {
      lines.push(
        `  ${file.status.padEnd(12)} ${file.path} [${file.classification}]`,
      );
    }
  }

  lines.push("", `Transactions (${report.transactions.length})`);

  if (report.transactions.length === 0) {
    lines.push("  No transaction records found.");
  } else {
    for (const transaction of report.transactions) {
      lines.push(`  ${transaction.status.padEnd(20)} ${transaction.id}`);
    }
  }

  lines.push("", `Adapters (${report.adapters.length})`);

  if (report.adapters.length === 0) {
    lines.push("  No selected adapter metadata available.");
  } else {
    for (const adapter of report.adapters) {
      lines.push(`  ${adapter.metadata.displayName} (${adapter.id})`);

      for (const [capability, details] of Object.entries(
        adapter.capabilities,
      )) {
        lines.push(
          `    ${capability}: target=${details.targetSupport}, integration=${details.integration.status}`,
        );
      }
    }
  }

  lines.push("", `Issues (${report.issues.length})`);

  if (report.issues.length === 0) {
    lines.push("  No issues found.");
  } else {
    for (const issue of report.issues) {
      const location = issue.path ? ` (${issue.path})` : "";
      lines.push(
        `  [${issue.severity.toUpperCase()}] ${issue.code}: ${issue.message}${location}`,
      );
    }
  }

  return lines.join("\n");
}

function formatStatus(status: InstallationCheckStatus): string {
  switch (status) {
    case "healthy":
      return "HEALTHY";
    case "attention-required":
      return "ATTENTION REQUIRED";
    case "invalid":
      return "INVALID";
    case "incomplete":
      return "INCOMPLETE";
    case "not-installed":
      return "NOT INSTALLED";
  }
}

function isExpectedFilesystemError(
  error: unknown,
): error is NodeJS.ErrnoException {
  if (!(error instanceof Error) || !("code" in error)) {
    return false;
  }

  const code = (error as NodeJS.ErrnoException).code;

  return ["EACCES", "EPERM", "ENOENT", "ENOTDIR", "EEXIST", "EIO"].includes(
    code ?? "",
  );
}
