import { createSafeFileReader, SafeFileReadError } from "./read-safe-file.js";
import { inspectTransactions } from "./transaction-inspection.js";
import type { TransactionInspection } from "./transaction-inspection.js";
import { projectConfigSchema } from "../config/schema.js";
import {
  inspectInstallationState,
  ManifestStorageError,
  readManagedBaseline,
} from "../installation/manifest/storage.js";
import type { InstallationState } from "../installation/manifest/storage.js";
import type {
  InstallationManifest,
  InstallationManifestFile,
} from "../installation/manifest/schema.js";
import { inspectAdapterCapabilities } from "./adapter-capability-inspection.js";
import type { AdapterCapabilityInspection } from "./adapter-capability-inspection.js";

const CONFIG_PATH = ".agent-workflow/config.json";
const MAX_INSTALLED_FILE_BYTES = 10 * 1024 * 1024;

export type InstallationCheckStatus =
  | "healthy"
  | "attention-required"
  | "invalid"
  | "incomplete"
  | "not-installed";

export type CheckedFileStatus =
  | "unchanged"
  | "modified"
  | "missing"
  | "unreadable"
  | "unsupported"
  | "unsafe-path"
  | "wrong-type";

export interface CheckedFile {
  readonly path: string;
  readonly classification: InstallationManifestFile["classification"];
  readonly status: CheckedFileStatus;
}

export type InstallationCheckIssueCode =
  | "INSTALLATION_INCOMPLETE"
  | "MANIFEST_INVALID"
  | "MANIFEST_UNSAFE"
  | "MANIFEST_TOO_LARGE"
  | "CONFIG_MISSING"
  | "CONFIG_INVALID"
  | "CONFIG_MISMATCH"
  | "FILE_MISSING"
  | "FILE_MODIFIED"
  | "FILE_UNREADABLE"
  | "FILE_UNSUPPORTED"
  | "FILE_UNSAFE_PATH"
  | "FILE_WRONG_TYPE"
  | "BASELINE_UNAVAILABLE"
  | "BASELINE_HASH_MISMATCH"
  | "TRANSACTION_INTERRUPTED"
  | "TRANSACTION_ROLLBACK_INCOMPLETE"
  | "TRANSACTION_JOURNAL_MISSING"
  | "TRANSACTION_UNREADABLE"
  | "TRANSACTION_INVALID"
  | "TRANSACTION_LIMIT_EXCEEDED";

export interface InstallationCheckIssue {
  readonly code: InstallationCheckIssueCode;
  readonly severity: "warning" | "error";
  readonly message: string;
  readonly path?: string;
}

export interface InstallationCheckReport {
  readonly status: InstallationCheckStatus;
  readonly root: string;
  readonly files: readonly CheckedFile[];
  readonly transactions: readonly TransactionInspection[];
  readonly adapters: readonly AdapterCapabilityInspection[];
  readonly issues: readonly InstallationCheckIssue[];
}

/**
 * Inspect only the files and metadata explicitly recorded by Pitcrew.
 *
 * This operation is read-only: it does not scan arbitrary project content,
 * execute project code, access the network, repair files, or mutate state.
 */
export async function checkInstallation(
  targetRoot: string,
): Promise<InstallationCheckReport> {
  let state: InstallationState;
  try {
    state = await inspectInstallationState(targetRoot);
  } catch (error) {
    if (!(error instanceof ManifestStorageError)) throw error;

    switch (error.code) {
      case "MANIFEST_INVALID":
      case "UNSAFE_PATH":
      case "MANIFEST_TOO_LARGE":
        return freezeReport({
          status: "invalid",
          root: targetRoot,
          files: [],
          transactions: [],
          adapters: [],
          issues: [manifestIssue(error)],
        });
      case "INVALID_ROOT":
        throw error;
      default:
        throw error;
    }
  }

  if (state.status === "not-installed") {
    return freezeReport({
      status: "not-installed",
      root: targetRoot,
      files: [],
      transactions: [],
      adapters: [],
      issues: [],
    });
  }

  if (state.status === "incomplete") {
    const transactionReport = await inspectTransactions(targetRoot);
    const issues: InstallationCheckIssue[] = [
      {
        code: "INSTALLATION_INCOMPLETE",
        severity: "warning",
        message:
          "Pitcrew metadata exists, but its installation manifest is missing.",
        path: ".agent-workflow/manifest.json",
      },
      ...transactionReport.issues,
    ];
    const status: InstallationCheckStatus = transactionReport.issues.some(
      (item) => item.severity === "error",
    )
      ? "invalid"
      : "incomplete";
    return freezeReport({
      status,
      root: targetRoot,
      files: [],
      transactions: transactionReport.transactions,
      adapters: [],
      issues,
    });
  }

  const installedReport = await inspectInstalledFiles(
    targetRoot,
    state.manifest,
  );
  const transactionReport = await inspectTransactions(targetRoot);
  const issues = [...installedReport.issues, ...transactionReport.issues];
  const status: InstallationCheckStatus =
    installedReport.status === "invalid" ||
    transactionReport.issues.some((item) => item.severity === "error")
      ? "invalid"
      : issues.length > 0
        ? "attention-required"
        : "healthy";
  return freezeReport({
    status,
    root: targetRoot,
    files: installedReport.files,
    transactions: transactionReport.transactions,
    adapters: inspectAdapterCapabilities(state.manifest.adapters),
    issues,
  });
}

async function inspectInstalledFiles(
  root: string,
  manifest: InstallationManifest,
): Promise<InstallationCheckReport> {
  const reader = await createSafeFileReader(root);
  const files: CheckedFile[] = [];
  const issues: InstallationCheckIssue[] = [];
  const readableContents = new Map<string, Buffer>();
  let invalid = false;

  for (const record of manifest.files) {
    let status: CheckedFileStatus;

    try {
      const result = await reader.read(
        record.destination,
        MAX_INSTALLED_FILE_BYTES,
      );
      status =
        result.sha256 === record.installedHash.toLowerCase()
          ? "unchanged"
          : "modified";
      if (record.destination === CONFIG_PATH) {
        readableContents.set(record.destination, result.content);
      }
    } catch (error) {
      status = mapFileReadStatus(error);
    }

    files.push(
      Object.freeze({
        path: record.destination,
        classification: record.classification,
        status,
      }),
    );

    const issue = fileIssue(record.destination, status);
    if (issue) issues.push(issue);
  }

  const configRecord = manifest.files.find(
    (file) => file.destination === CONFIG_PATH,
  );

  if (!configRecord || configRecord.classification !== "user-config") {
    invalid = true;
    issues.push({
      code: "CONFIG_MISSING",
      severity: "error",
      message:
        "The installation manifest does not record the required Pitcrew project configuration.",
      path: CONFIG_PATH,
    });
  } else {
    const configContent = readableContents.get(CONFIG_PATH);
    if (configContent !== undefined) {
      const configResult = validateProjectConfig(configContent, manifest);
      if (configResult) {
        issues.push(configResult);
        if (configResult.code === "CONFIG_INVALID") invalid = true;
      }
    }
  }

  for (const record of manifest.files) {
    if (record.classification !== "managed") continue;

    try {
      await readManagedBaseline(root, record);
    } catch (error) {
      const baselineCode =
        error instanceof ManifestStorageError ? error.code : undefined;
      const hashMismatch = baselineCode === "BASELINE_HASH_MISMATCH";

      issues.push({
        code: hashMismatch ? "BASELINE_HASH_MISMATCH" : "BASELINE_UNAVAILABLE",
        severity: "warning",
        message: hashMismatch
          ? "The managed baseline does not match its recorded SHA-256 hash."
          : "The managed baseline is missing or could not be inspected safely.",
        path: record.baselinePath,
      });
    }
  }

  const status: InstallationCheckStatus = invalid
    ? "invalid"
    : issues.length > 0
      ? "attention-required"
      : "healthy";

  return freezeReport({
    status,
    root,
    files,
    transactions: [],
    adapters: [],
    issues,
  });
}

function validateProjectConfig(
  content: Buffer,
  manifest: InstallationManifest,
): InstallationCheckIssue | undefined {
  let value: unknown;

  try {
    value = JSON.parse(content.toString("utf8")) as unknown;
  } catch {
    return {
      code: "CONFIG_INVALID",
      severity: "error",
      message: "The Pitcrew project configuration is not valid JSON.",
      path: CONFIG_PATH,
    };
  }

  const parsed = projectConfigSchema.safeParse(value);
  if (!parsed.success) {
    return {
      code: "CONFIG_INVALID",
      severity: "error",
      message:
        "The Pitcrew project configuration does not match the supported schema.",
      path: CONFIG_PATH,
    };
  }

  const config = parsed.data;
  const adaptersMatch =
    config.adapters.length === manifest.adapters.length &&
    config.adapters.every(
      (adapter, index) => adapter === manifest.adapters[index],
    );

  if (
    config.templateVersion !== manifest.templateVersion ||
    config.profile !== manifest.profile ||
    !adaptersMatch
  ) {
    return {
      code: "CONFIG_MISMATCH",
      severity: "warning",
      message:
        "The project configuration metadata does not agree with the installation manifest.",
      path: CONFIG_PATH,
    };
  }

  return undefined;
}

function mapFileReadStatus(error: unknown): CheckedFileStatus {
  if (!(error instanceof SafeFileReadError)) return "unreadable";

  switch (error.code) {
    case "NOT_FOUND":
      return "missing";
    case "SENSITIVE_PATH":
    case "INVALID_PATH":
    case "UNSAFE_PATH":
      return "unsafe-path";
    case "NOT_REGULAR_FILE":
      return "wrong-type";
    case "TOO_LARGE":
    case "INVALID_LIMIT":
      return "unsupported";
    case "ACCESS_DENIED":
    case "FILE_CHANGED":
    case "READ_FAILED":
    case "INVALID_ROOT":
      return "unreadable";
  }
}

function fileIssue(
  path: string,
  status: CheckedFileStatus,
): InstallationCheckIssue | undefined {
  switch (status) {
    case "unchanged":
      return undefined;
    case "modified":
      return {
        code: "FILE_MODIFIED",
        severity: "warning",
        message:
          "The installed file differs from the content recorded in the manifest.",
        path,
      };
    case "missing":
      return {
        code: "FILE_MISSING",
        severity: "warning",
        message: "The installed file recorded in the manifest is missing.",
        path,
      };
    case "unreadable":
      return {
        code: "FILE_UNREADABLE",
        severity: "warning",
        message: "The installed file could not be inspected.",
        path,
      };
    case "unsupported":
      return {
        code: "FILE_UNSUPPORTED",
        severity: "warning",
        message: "The installed file exceeds the supported inspection limit.",
        path,
      };
    case "unsafe-path":
      return {
        code: "FILE_UNSAFE_PATH",
        severity: "warning",
        message:
          "The installed file path is unsafe or excluded from inspection.",
        path,
      };
    case "wrong-type":
      return {
        code: "FILE_WRONG_TYPE",
        severity: "warning",
        message: "The installed destination is not a regular file.",
        path,
      };
  }
}

function manifestIssue(error: ManifestStorageError): InstallationCheckIssue {
  switch (error.code) {
    case "MANIFEST_TOO_LARGE":
      return {
        code: "MANIFEST_TOO_LARGE",
        severity: "error",
        message: "The installation manifest exceeds the supported size limit.",
        path: ".agent-workflow/manifest.json",
      };
    case "UNSAFE_PATH":
      return {
        code: "MANIFEST_UNSAFE",
        severity: "error",
        message:
          "The installation manifest path is unsafe or is not a regular file.",
        path: ".agent-workflow/manifest.json",
      };
    case "MANIFEST_INVALID":
      return {
        code: "MANIFEST_INVALID",
        severity: "error",
        message:
          "The installation manifest is invalid or could not be safely read.",
        path: ".agent-workflow/manifest.json",
      };
    case "INVALID_ROOT":
      // Handled as an operational error by checkInstallation.
      throw error;
    default:
      throw error;
  }
}

function freezeReport(
  report: InstallationCheckReport,
): InstallationCheckReport {
  return Object.freeze({
    ...report,
    files: Object.freeze([...report.files]),
    transactions: Object.freeze([...(report.transactions ?? [])]),
    adapters: Object.freeze([...(report.adapters ?? [])]),
    issues: Object.freeze([...report.issues]),
  });
}
