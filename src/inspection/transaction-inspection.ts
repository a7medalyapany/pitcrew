import { opendir, lstat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { createSafeFileReader, SafeFileReadError } from "./read-safe-file.js";
import { isSafeInspectionPath } from "./path-policy.js";

const TRANSACTION_ROOT = ".agent-workflow/transactions";
const MAX_TRANSACTIONS = 256;
const MAX_JOURNAL_BYTES = 1024 * 1024;
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const SHA256 = /^[a-f0-9]{64}$/i;
const JOURNAL_KEYS = new Set(["schemaVersion", "transactionId", "planId", "targetRoot", "status", "startedAt", "completedAt", "entries", "failure", "rollbackErrors"]);
const ENTRY_KEYS = new Set(["operationId", "destination", "kind", "expectedHash", "backupPath", "state"]);

export type TransactionStatus = "applying" | "committed" | "rolled-back" | "rollback-incomplete" | "incomplete" | "unreadable" | "invalid";
export type TransactionIssueCode = "TRANSACTION_INTERRUPTED" | "TRANSACTION_ROLLBACK_INCOMPLETE" | "TRANSACTION_JOURNAL_MISSING" | "TRANSACTION_UNREADABLE" | "TRANSACTION_INVALID" | "TRANSACTION_LIMIT_EXCEEDED";
export interface TransactionInspection { readonly id: string; readonly status: TransactionStatus; }
export interface TransactionInspectionIssue { readonly code: TransactionIssueCode; readonly severity: "warning" | "error"; readonly message: string; readonly path: string; }
export interface TransactionInspectionReport { readonly transactions: readonly TransactionInspection[]; readonly issues: readonly TransactionInspectionIssue[]; }

/** Read-only inspection of direct transaction directories and their journals. */
export async function inspectTransactions(root: string): Promise<TransactionInspectionReport> {
  const transactions: TransactionInspection[] = [];
  const issues: TransactionInspectionIssue[] = [];
  const metadataPath = join(root, ".agent-workflow");
  const transactionPath = join(root, TRANSACTION_ROOT);

  let metadataInfo;
  try { metadataInfo = await lstat(metadataPath); }
  catch (error) { if (isCode(error, "ENOENT")) return freezeReport(transactions, issues); return unreadableRoot(issues, transactions); }
  if (metadataInfo.isSymbolicLink() || !metadataInfo.isDirectory()) {
    issues.push(issue("TRANSACTION_INVALID", "error", "Pitcrew transaction metadata path is unsafe.", TRANSACTION_ROOT));
    return freezeReport(transactions, issues);
  }

  let directoryInfo;
  try { directoryInfo = await lstat(transactionPath); }
  catch (error) { if (isCode(error, "ENOENT")) return freezeReport(transactions, issues); return unreadableRoot(issues, transactions); }
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
    issues.push(issue("TRANSACTION_INVALID", "error", "Pitcrew transaction directory is unsafe.", TRANSACTION_ROOT));
    return freezeReport(transactions, issues);
  }

  let reader;
  try { reader = await createSafeFileReader(root); }
  catch { return unreadableRoot(issues, transactions); }

  let directory;
  try { directory = await opendir(transactionPath); }
  catch { return unreadableRoot(issues, transactions); }

  let count = 0;
  try {
    for await (const entry of directory) {
      count += 1;
      if (count > MAX_TRANSACTIONS) {
        issues.push(issue("TRANSACTION_LIMIT_EXCEEDED", "warning", "Transaction inspection stopped after the supported directory limit.", TRANSACTION_ROOT));
        break;
      }
      const id = entry.name;
      const relativeDirectory = `${TRANSACTION_ROOT}/${safeDisplayId(id)}`;
      const absoluteDirectory = join(transactionPath, id);
      if (!ID_PATTERN.test(id) || entry.isSymbolicLink() || !entry.isDirectory()) {
        transactions.push(Object.freeze({ id: safeDisplayId(id), status: "invalid" }));
        issues.push(issue("TRANSACTION_INVALID", "error", "A transaction entry has an unsafe name or type.", relativeDirectory));
        continue;
      }
      let childInfo;
      try { childInfo = await lstat(absoluteDirectory); }
      catch { transactions.push(Object.freeze({ id, status: "unreadable" })); issues.push(issue("TRANSACTION_UNREADABLE", "warning", "A transaction directory could not be inspected.", relativeDirectory)); continue; }
      if (childInfo.isSymbolicLink() || !childInfo.isDirectory()) {
        transactions.push(Object.freeze({ id, status: "invalid" }));
        issues.push(issue("TRANSACTION_INVALID", "error", "A transaction directory is not a safe directory.", relativeDirectory));
        continue;
      }

      const journalRelativePath = `${relativeDirectory}/transaction.json`;
      let content: Buffer;
      try { content = (await reader.read(journalRelativePath, MAX_JOURNAL_BYTES)).content; }
      catch (error) {
        if (error instanceof SafeFileReadError && error.code === "NOT_FOUND") {
          transactions.push(Object.freeze({ id, status: "incomplete" }));
          issues.push(issue("TRANSACTION_JOURNAL_MISSING", "warning", "A transaction directory has no journal and may represent an interrupted install.", journalRelativePath));
        } else if (error instanceof SafeFileReadError && ["INVALID_PATH", "SENSITIVE_PATH", "UNSAFE_PATH", "NOT_REGULAR_FILE"].includes(error.code)) {
          transactions.push(Object.freeze({ id, status: "invalid" }));
          issues.push(issue("TRANSACTION_INVALID", "error", "A transaction journal path is unsafe or has an invalid type.", journalRelativePath));
        } else {
          transactions.push(Object.freeze({ id, status: "unreadable" }));
          issues.push(issue("TRANSACTION_UNREADABLE", "warning", "A transaction journal could not be safely read within the inspection limits.", journalRelativePath));
        }
        continue;
      }

      let parsed: unknown;
      try { parsed = JSON.parse(content.toString("utf8")) as unknown; }
      catch {
        transactions.push(Object.freeze({ id, status: "invalid" }));
        issues.push(issue("TRANSACTION_INVALID", "error", "A transaction journal is not valid JSON.", journalRelativePath));
        continue;
      }
      const status = validateJournal(parsed, root, id);
      if (!status) {
        transactions.push(Object.freeze({ id, status: "invalid" }));
        issues.push(issue("TRANSACTION_INVALID", "error", "A transaction journal has an invalid schema, identity, or path.", journalRelativePath));
        continue;
      }
      transactions.push(Object.freeze({ id, status }));
      if (status === "applying") issues.push(issue("TRANSACTION_INTERRUPTED", "warning", "A transaction is still marked as applying and may need recovery.", journalRelativePath));
      if (status === "rollback-incomplete") issues.push(issue("TRANSACTION_ROLLBACK_INCOMPLETE", "warning", "A transaction rollback was incomplete; preserve its transaction directory for recovery.", journalRelativePath));
    }
  } finally {
    await directory.close().catch(() => undefined);
  }
  return freezeReport(transactions, issues);
}

function validateJournal(value: unknown, root: string, expectedId: string): TransactionStatus | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, JOURNAL_KEYS)) return undefined;
  if (value.schemaVersion !== 1 || value.transactionId !== expectedId || typeof value.planId !== "string" || !SHA256.test(value.planId)) return undefined;
  if (typeof value.targetRoot !== "string" || !isAbsolute(value.targetRoot) || !samePath(value.targetRoot, root)) return undefined;
  if (!isIsoDate(value.startedAt)) return undefined;
  if (value.completedAt !== undefined && !isIsoDate(value.completedAt)) return undefined;
  const statuses = ["applying", "committed", "rolled-back", "rollback-incomplete"] as const;
  if (!statuses.includes(value.status as typeof statuses[number]) || !Array.isArray(value.entries)) return undefined;
  if (value.entries.length > 20_000) return undefined;
  if (value.failure !== undefined && typeof value.failure !== "string") return undefined;
  if (value.rollbackErrors !== undefined && (!Array.isArray(value.rollbackErrors) || !value.rollbackErrors.every((item) => typeof item === "string"))) return undefined;
  if ((value.failure !== undefined || value.rollbackErrors !== undefined) && value.status !== "rolled-back" && value.status !== "rollback-incomplete") return undefined;
  if ((value.status === "rolled-back" || value.status === "rollback-incomplete") && (typeof value.failure !== "string" || !Array.isArray(value.rollbackErrors))) return undefined;

  const operationIds = new Set<string>();
  const destinations = new Set<string>();
  for (const entry of value.entries) {
    if (!isRecord(entry) || !hasOnlyKeys(entry, ENTRY_KEYS)) return undefined;
    if (typeof entry.operationId !== "string" || entry.operationId.length === 0 || entry.operationId.length > 256 || operationIds.has(entry.operationId)) return undefined;
    operationIds.add(entry.operationId);
    if (typeof entry.destination !== "string" || !isSafeInspectionPath(entry.destination)) return undefined;
    const destinationKey = entry.destination.toLowerCase();
    if (destinations.has(destinationKey)) return undefined;
    destinations.add(destinationKey);
    if (!["createFile", "updateFile", "createDirectory"].includes(String(entry.kind))) return undefined;
    if (!["pending", "backed-up", "applied"].includes(String(entry.state))) return undefined;
    if (entry.expectedHash !== undefined && (typeof entry.expectedHash !== "string" || !SHA256.test(entry.expectedHash))) return undefined;
    if ((entry.kind === "createFile" || entry.kind === "updateFile") && typeof entry.expectedHash !== "string") return undefined;
    if (entry.kind === "createDirectory" && entry.expectedHash !== undefined) return undefined;
    if (entry.kind === "updateFile") {
      if (typeof entry.backupPath !== "string" || !isAbsolute(entry.backupPath)) return undefined;
      const expectedBackup = join(root, TRANSACTION_ROOT, expectedId, "backups", ...entry.destination.split("/"));
      if (!samePath(entry.backupPath, expectedBackup)) return undefined;
    } else {
      if (entry.backupPath !== undefined || entry.state === "backed-up") return undefined;
    }
  }
  return value.status as TransactionStatus;
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean { return Object.keys(value).every((key) => allowed.has(key)); }
function isIsoDate(value: unknown): value is string { if (typeof value !== "string") return false; const time = Date.parse(value); return Number.isFinite(time) && new Date(time).toISOString() === value; }
function samePath(left: string, right: string): boolean { const a = resolve(left); const b = resolve(right); return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b; }
function isCode(error: unknown, code: string): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === code; }
function safeDisplayId(value: string): string { return value.length <= 80 && /^[a-zA-Z0-9._-]+$/.test(value) ? value : "[unsafe-entry]"; }
function issue(code: TransactionIssueCode, severity: "warning" | "error", message: string, path: string): TransactionInspectionIssue { return Object.freeze({ code, severity, message, path }); }
function unreadableRoot(issues: TransactionInspectionIssue[], transactions: TransactionInspection[]): TransactionInspectionReport { issues.push(issue("TRANSACTION_UNREADABLE", "warning", "Transaction metadata could not be safely inspected.", TRANSACTION_ROOT)); return freezeReport(transactions, issues); }
function freezeReport(transactions: TransactionInspection[], issues: TransactionInspectionIssue[]): TransactionInspectionReport { return Object.freeze({ transactions: Object.freeze([...transactions]), issues: Object.freeze([...issues]) }); }
