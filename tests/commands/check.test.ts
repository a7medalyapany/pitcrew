import { mkdtemp, readFile, rm, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  formatCheckReport,
  getCheckExitCode,
  runCheck,
} from "../../src/commands/check.js";
import type { InstallationCheckReport } from "../../src/inspection/installation-check.js";

const temporaryDirectories: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pitcrew-check-")));

  temporaryDirectories.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("check command", () => {
  it("reports a project with no installation", async () => {
    const root = await makeRoot();

    const outcome = await runCheck({ targetPath: root });

    expect(outcome.kind).toBe("report");

    if (outcome.kind !== "report") return;

    expect(outcome.result.report.status).toBe("not-installed");
    expect(outcome.result.exitCode).toBe(2);
  });

  it("does not modify a project while checking it", async () => {
    const root = await makeRoot();
    const sentinel = join(root, "keep.txt");

    await writeFile(sentinel, "Keep this file unchanged.\n");

    const before = await readFile(sentinel, "utf8");
    const outcome = await runCheck({ targetPath: root });
    const after = await readFile(sentinel, "utf8");

    expect(outcome.kind).toBe("report");
    expect(after).toBe(before);
  });

  it("returns an operational error for a missing target", async () => {
    const root = await makeRoot();

    const outcome = await runCheck({
      targetPath: join(root, "missing"),
    });

    expect(outcome).toMatchObject({
      kind: "error",
      exitCode: 1,
      code: "TARGET_NOT_FOUND",
    });
  });

  it("maps every installation status to its agreed exit code", () => {
    expect(getCheckExitCode("healthy")).toBe(0);
    expect(getCheckExitCode("attention-required")).toBe(2);
    expect(getCheckExitCode("incomplete")).toBe(2);
    expect(getCheckExitCode("not-installed")).toBe(2);
    expect(getCheckExitCode("invalid")).toBe(3);
  });

  it("formats JSON without changing the report", () => {
    const report: InstallationCheckReport = {
      status: "not-installed",
      root: "/example/project",
      files: [],
      transactions: [],
      adapters: [],
      issues: [],
    };

    const formatted = formatCheckReport(report, true);

    expect(JSON.parse(formatted)).toEqual(report);
    expect(formatted).toContain('"status": "not-installed"');
  });

  it("formats a readable report for terminal output", () => {
    const report: InstallationCheckReport = {
      status: "attention-required",
      root: "/example/project",
      files: [
        {
          path: "AGENTS.md",
          classification: "managed",
          status: "modified",
        },
      ],
      transactions: [
        {
          id: "transaction-123",
          status: "applying",
        },
      ],
      adapters: [],
      issues: [
        {
          code: "FILE_MODIFIED",
          severity: "warning",
          message: "The installed file differs from the recorded content.",
          path: "AGENTS.md",
        },
      ],
    };

    const formatted = formatCheckReport(report);

    expect(formatted).toContain("ATTENTION REQUIRED");
    expect(formatted).toContain("AGENTS.md");
    expect(formatted).toContain("transaction-123");
    expect(formatted).toContain("FILE_MODIFIED");
  });
});
