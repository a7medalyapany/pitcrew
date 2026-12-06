import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkInstallation } from "../../src/inspection/installation-check.js";
import {
  classifyTransactionDestinationOverlap,
  inspectTransactions,
} from "../../src/inspection/transaction-inspection.js";

const roots: string[] = [];
const id = "txn-test-01";
const planId = "a".repeat(64);

async function makeRoot(): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "pitcrew-txn-check-")),
  );

  roots.push(root);

  await mkdir(join(root, ".agent-workflow", "transactions"), {
    recursive: true,
  });

  return root;
}

function journal(
  root: string,
  status: string = "applying",
  entries: unknown[] = [],
) {
  return {
    schemaVersion: 1,
    transactionId: id,
    planId,
    targetRoot: root,
    status,
    startedAt: "2026-12-01T10:00:00.000Z",
    ...(status === "committed"
      ? { completedAt: "2026-12-01T10:01:00.000Z" }
      : {}),
    ...(status === "rolled-back" || status === "rollback-incomplete"
      ? { failure: "private failure text", rollbackErrors: [] }
      : {}),
    entries,
  };
}

async function writeJournal(root: string, value: unknown): Promise<void> {
  const directory = join(root, ".agent-workflow", "transactions", id);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "transaction.json"), JSON.stringify(value));
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("transaction inspection", () => {
  it.each([
    "applying",
    "committed",
    "rolled-back",
    "rollback-incomplete",
  ] as const)("recognizes %s journals", async (status) => {
    const root = await makeRoot();
    await writeJournal(root, journal(root, status));
    const report = await inspectTransactions(root);
    expect(report.transactions).toEqual([{ id, status }]);
    expect(report.validatedScopes).toEqual([{ id, status, targetRoot: root, destinations: [] }]);
    expect(JSON.stringify(report)).not.toContain("private failure text");
    expect(JSON.stringify(report)).not.toContain("rollbackErrors");
    if (status === "applying")
      expect(report.issues[0]?.code).toBe("TRANSACTION_INTERRUPTED");
    if (status === "rollback-incomplete")
      expect(report.issues[0]?.code).toBe("TRANSACTION_ROLLBACK_INCOMPLETE");
  });

  it("exposes validated destinations only for journals that pass full validation", async () => {
    const root = await makeRoot();
    const entry = {
      operationId: "managed-file",
      destination: "managed/Guide.md",
      kind: "createFile",
      expectedHash: "c".repeat(64),
      state: "applied",
    };
    await writeJournal(root, journal(root, "applying", [entry]));

    const valid = await inspectTransactions(root);
    expect(valid.validatedScopes).toEqual([{
      id,
      status: "applying",
      targetRoot: root,
      destinations: ["managed/Guide.md"],
    }]);
    expect(Object.isFrozen(valid.validatedScopes[0]?.destinations)).toBe(true);

    await writeJournal(root, journal(root, "applying", [{ ...entry, destination: "../outside" }]));
    const invalid = await inspectTransactions(root);
    expect(invalid.transactions[0]?.status).toBe("invalid");
    expect(invalid.validatedScopes).toEqual([]);
  });

  it("reports the real canonical root when inspection uses a directory alias", async () => {
    if (process.platform === "win32") return;
    const root = await makeRoot();
    const alias = `${root}-alias`;
    roots.push(alias);
    await symlink(root, alias, "dir");
    await writeJournal(root, journal(root, "applying", [{
      operationId: "managed-file",
      destination: "managed/file.md",
      kind: "createFile",
      expectedHash: "c".repeat(64),
      state: "applied",
    }]));

    const report = await inspectTransactions(alias);
    expect(report).toMatchObject({ transactions: [{ status: "applying" }] });
    expect(report.transactions[0]?.status).toBe("applying");
    expect(report.validatedScopes[0]?.targetRoot).toBe(root);
    expect(report.validatedScopes[0]?.destinations).toEqual(["managed/file.md"]);
  });

  it("classifies exact, case-insensitive, and parent-child overlap without choosing policy", async () => {
    const root = await makeRoot();
    await writeJournal(root, journal(root, "applying", [{
      operationId: "managed-file",
      destination: "managed/Guide.md",
      kind: "createFile",
      expectedHash: "c".repeat(64),
      state: "applied",
    }]));
    const [scope] = (await inspectTransactions(root)).validatedScopes;
    expect(scope).toBeDefined();

    expect(classifyTransactionDestinationOverlap(scope!, root, ["managed/Guide.md"]))
      .toBe("same-root-overlap");
    expect(classifyTransactionDestinationOverlap(scope!, root, ["MANAGED/guide.MD"]))
      .toBe("same-root-overlap");
    expect(classifyTransactionDestinationOverlap(scope!, root, ["managed"]))
      .toBe("same-root-overlap");
    expect(classifyTransactionDestinationOverlap(scope!, root, ["managed/Guide.md/child"]))
      .toBe("same-root-overlap");
    expect(classifyTransactionDestinationOverlap(scope!, root, ["other/file.md"]))
      .toBe("same-root-disjoint");
    expect(classifyTransactionDestinationOverlap(scope!, join(root, "other-root"), ["managed/Guide.md"]))
      .toBe("different-root");
    expect(classifyTransactionDestinationOverlap(scope!, root, ["../outside"]))
      .toBe("invalid-destination");
    expect(classifyTransactionDestinationOverlap(scope!, root, Array(10_001).fill("safe/file.md")))
      .toBe("limit-exceeded");
    expect(classifyTransactionDestinationOverlap(scope!, root, Array(10_000).fill("a/b/c/d/e/f/g/h/i/j/k")))
      .toBe("limit-exceeded");
    expect(classifyTransactionDestinationOverlap({ ...scope!, destinations: Array(20_001).fill("safe/file.md") }, root, []))
      .toBe("limit-exceeded");
    expect(classifyTransactionDestinationOverlap(scope!, `${root}/../${root.split("/").pop()}`, ["safe/file.md"]))
      .toBe("invalid-root");
  });

  it("validates update backup paths against the exact transaction destination", async () => {
    const root = await makeRoot();
    const entry = {
      operationId: "update-1",
      destination: "managed/instructions.md",
      kind: "updateFile",
      expectedHash: "b".repeat(64),
      backupPath: join(
        root,
        ".agent-workflow",
        "transactions",
        id,
        "backups",
        "managed",
        "instructions.md",
      ),
      state: "pending",
    };
    await writeJournal(root, journal(root, "applying", [entry]));
    expect((await inspectTransactions(root)).transactions[0]?.status).toBe(
      "applying",
    );
    await writeJournal(
      root,
      journal(root, "applying", [
        { ...entry, backupPath: join(root, "elsewhere", "instructions.md") },
      ]),
    );
    expect((await inspectTransactions(root)).transactions[0]?.status).toBe(
      "invalid",
    );
    expect((await inspectTransactions(root)).validatedScopes).toEqual([]);
  });

  it("reports missing and malformed journals without exposing their contents", async () => {
    const root = await makeRoot();
    const directory = join(root, ".agent-workflow", "transactions", id);
    await mkdir(directory);
    expect((await inspectTransactions(root)).transactions[0]?.status).toBe(
      "incomplete",
    );
    expect((await inspectTransactions(root)).validatedScopes).toEqual([]);
    await writeFile(join(directory, "transaction.json"), "{not-json");
    expect((await inspectTransactions(root)).transactions[0]?.status).toBe(
      "invalid",
    );
    expect((await inspectTransactions(root)).validatedScopes).toEqual([]);
  });

  it("treats oversized journals as unreadable warnings", async () => {
    const root = await makeRoot();
    const directory = join(root, ".agent-workflow", "transactions", id);
    await mkdir(directory);
    await writeFile(
      join(directory, "transaction.json"),
      " ".repeat(1024 * 1024 + 1),
    );
    const report = await inspectTransactions(root);
    expect(report.transactions[0]?.status).toBe("unreadable");
    expect(report.validatedScopes).toEqual([]);
    expect(report.issues[0]?.code).toBe("TRANSACTION_UNREADABLE");
  });

  it("rejects a journal whose target root does not match the inspected project", async () => {
    const root = await makeRoot();
    await writeJournal(root, {
      ...journal(root),
      targetRoot: join(root, "other"),
    });
    expect((await inspectTransactions(root)).transactions[0]?.status).toBe(
      "invalid",
    );
  });

  it("rejects duplicate operation IDs and unsafe destinations", async () => {
    const root = await makeRoot();
    const base = {
      operationId: "same",
      destination: "safe/file.md",
      kind: "createFile",
      expectedHash: "c".repeat(64),
      state: "pending",
    };
    await writeJournal(
      root,
      journal(root, "applying", [
        base,
        { ...base, destination: "safe/other.md" },
      ]),
    );
    expect((await inspectTransactions(root)).transactions[0]?.status).toBe(
      "invalid",
    );
    await writeJournal(
      root,
      journal(root, "applying", [
        { ...base, operationId: "first", destination: "safe/File.md" },
        { ...base, operationId: "second", destination: "safe/file.MD" },
      ]),
    );
    expect((await inspectTransactions(root)).transactions[0]?.status).toBe(
      "invalid",
    );
    await writeJournal(
      root,
      journal(root, "applying", [
        { ...base, operationId: "other", destination: "../outside" },
      ]),
    );
    expect((await inspectTransactions(root)).transactions[0]?.status).toBe(
      "invalid",
    );
  });

  it("rejects a symlink transaction directory", async () => {
    if (process.platform === "win32") return;
    const root = await makeRoot();
    const outside = join(root, "outside");
    await mkdir(outside);
    await symlink(outside, join(root, ".agent-workflow", "transactions", id));
    expect((await inspectTransactions(root)).transactions[0]?.status).toBe(
      "invalid",
    );
  });

  it("stops after the bounded number of direct entries", async () => {
    const root = await makeRoot();
    const base = join(root, ".agent-workflow", "transactions");
    await Promise.all(
      Array.from({ length: 257 }, (_, index) =>
        mkdir(join(base, `txn-${String(index).padStart(3, "0")}`)),
      ),
    );
    const report = await inspectTransactions(root);
    expect(report.transactions).toHaveLength(256);
    expect(
      report.issues.some((item) => item.code === "TRANSACTION_LIMIT_EXCEEDED"),
    ).toBe(true);
  });

  it("includes interrupted transaction findings for incomplete installations", async () => {
    const root = await makeRoot();
    await writeJournal(root, journal(root, "applying"));
    const report = await checkInstallation(root);
    expect(report.status).toBe("incomplete");
    expect(report.transactions).toEqual([{ id, status: "applying" }]);
    expect(report.issues.map((item) => item.code)).toContain(
      "TRANSACTION_INTERRUPTED",
    );
  });

  it("does not inspect transaction backups", async () => {
    const root = await makeRoot();
    const backup = join(
      root,
      ".agent-workflow",
      "transactions",
      id,
      "backups",
      "private.txt",
    );
    await mkdir(join(root, ".agent-workflow", "transactions", id, "backups"), {
      recursive: true,
    });
    await writeFile(backup, "must never be read");
    await writeJournal(root, journal(root, "committed"));
    const report = await inspectTransactions(root);
    expect(report.transactions[0]?.status).toBe("committed");
    expect(JSON.stringify(report)).not.toContain("must never be read");
  });
});
