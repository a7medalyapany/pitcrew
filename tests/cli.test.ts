import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  realpath,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { CLI_NAME, PROJECT_NAME } from "../src/identity.js";

const cliEntry = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const tsxLoader = import.meta.resolve("tsx");
const temporaryDirectories: string[] = [];

async function makeTarget(): Promise<string> {
  const target = await mkdtemp(join(tmpdir(), "pitcrew-cli-"));
  const canonicalTarget = await realpath(target);

  temporaryDirectories.push(canonicalTarget);
  return canonicalTarget;
}

function runCli(args: string[], cwd: string) {
  return spawnSync(
    process.execPath,
    ["--import", tsxLoader, cliEntry, ...args],
    {
      cwd,
      encoding: "utf8",
      timeout: 15_000,
    },
  );
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("project identity", () => {
  it("uses Pitcrew as the project name and CLI command", () => {
    expect(PROJECT_NAME).toBe("Pitcrew");
    expect(CLI_NAME).toBe("pitcrew");
  });
});

describe("check CLI integration", () => {
  it("uses the current working directory when no target is supplied", async () => {
    const target = await makeTarget();

    const result = runCli(["check"], target);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("NOT INSTALLED");
    expect(result.stdout).toContain(target);
  });

  it("checks an explicitly supplied project directory", async () => {
    const cwd = await makeTarget();
    const target = await makeTarget();

    const result = runCli(["check", target], cwd);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("NOT INSTALLED");
    expect(result.stdout).toContain(target);
    expect(result.stdout).not.toContain(cwd);
  });

  it("prints valid JSON when --json is supplied", async () => {
    const target = await makeTarget();

    const result = runCli(["check", target, "--json"], target);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(2);

    const report = JSON.parse(result.stdout) as {
      status: string;
      root: string;
      files: unknown[];
      transactions: unknown[];
      adapters: unknown[];
      issues: unknown[];
    };

    expect(report).toMatchObject({
      status: "not-installed",
      root: target,
      files: [],
      transactions: [],
      adapters: [],
      issues: [],
    });
  });

  it("returns a safe operational error for a missing target", async () => {
    const cwd = await makeTarget();
    const missingTarget = join(cwd, "does-not-exist");

    const result = runCli(["check", missingTarget, "--json"], cwd);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);

    const output = JSON.parse(result.stderr) as {
      error: string;
      code: string;
    };

    expect(output.error).toBeTruthy();
    expect(output.code).toBe("TARGET_NOT_FOUND");
    expect(result.stderr).not.toContain("stack");
    expect(result.stderr).not.toContain("node:internal");
  });

  it("does not modify the target project", async () => {
    const target = await makeTarget();
    const sentinelPath = join(target, "keep-me.txt");
    const originalContent = "User-owned content must remain untouched.\n";

    await writeFile(sentinelPath, originalContent, "utf8");

    const before = await readdir(target);
    const result = runCli(["check", target], target);
    const after = await readdir(target);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(2);
    expect(after).toEqual(before);
    expect(await readFile(sentinelPath, "utf8")).toBe(originalContent);
  });
});

describe("update CLI integration", () => {
  it("reports that an installation is required without modifying the target", async () => {
    const target = await makeTarget();
    const before = await readdir(target);

    const result = runCli(["update", target, "--json"], target);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({ code: "NOT_INSTALLED" });
    expect(await readdir(target)).toEqual(before);
  });
});
