import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkInstallation } from "../../src/inspection/installation-check.js";

const roots: string[] = [];
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

async function makeRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pitcrew-check-")));
  roots.push(root);
  return root;
}

async function put(
  root: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const absolutePath = join(root, ...relativePath.split("/"));
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, content, "utf8");
}

async function installFixture(
  root: string,
  options: {
    readonly guideContent?: string;
    readonly omitGuide?: boolean;
    readonly omitBaseline?: boolean;
    readonly configProfile?: "minimal" | "standard" | "strict";
    readonly configContent?: string;
  } = {},
): Promise<void> {
  const guide = "# Project guide\n";
  const config = {
    schemaVersion: 1,
    templateVersion: "1.0.0",
    profile: options.configProfile ?? "standard",
    adapters: ["generic"],
  };
  const configContent =
    options.configContent ?? `${JSON.stringify(config, null, 2)}\n`;

  const manifest = {
    schemaVersion: 1,
    cliVersion: "0.1.0",
    templateVersion: "1.0.0",
    templateId: "core",
    templateSource: { type: "bundled" },
    installedAt: "2026-11-27T00:00:00.000Z",
    profile: "standard",
    adapters: ["generic"],
    files: [
      {
        destination: "docs/guide.md",
        sourcePath: "core/docs/guide.md",
        installedHash: hash(guide),
        baselineHash: hash(guide),
        classification: "managed",
        baselinePath: ".agent-workflow/baselines/docs/guide.md",
      },
      {
        destination: ".agent-workflow/config.json",
        sourcePath: "generated/.agent-workflow/config.json",
        installedHash: hash(configContent),
        classification: "user-config",
      },
    ],
    createdDirectories: [],
    skippedConflicts: [],
  };

  if (!options.omitGuide) {
    await put(root, "docs/guide.md", options.guideContent ?? guide);
  }
  if (!options.omitBaseline) {
    await put(root, ".agent-workflow/baselines/docs/guide.md", guide);
  }
  await put(root, ".agent-workflow/config.json", configContent);
  await put(
    root,
    ".agent-workflow/manifest.json",
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("checkInstallation", () => {
  it("reports a fresh project as not-installed", async () => {
    const root = await makeRoot();

    const report = await checkInstallation(root);

    expect(report.status).toBe("not-installed");
    expect(report.files).toEqual([]);
    expect(report.issues).toEqual([]);
  });

  it("reports metadata without a manifest as incomplete", async () => {
    const root = await makeRoot();
    await mkdir(join(root, ".agent-workflow"));

    const report = await checkInstallation(root);

    expect(report.status).toBe("incomplete");
    expect(report.issues[0]?.code).toBe("INSTALLATION_INCOMPLETE");
  });

  it("reports a valid installation as healthy", async () => {
    const root = await makeRoot();
    await installFixture(root);

    const report = await checkInstallation(root);

    expect(report.status).toBe("healthy");
    expect(report.files.map((file) => file.status)).toEqual([
      "unchanged",
      "unchanged",
    ]);
    expect(report.issues).toEqual([]);
  });

  it("reports only selected adapter capabilities without changing installation health", async () => {
    const root = await makeRoot();
    await installFixture(root);

    const report = await checkInstallation(root);

    expect(report.status).toBe("healthy");
    expect(report.adapters.map((adapter) => adapter.id)).toEqual(["generic"]);

    expect(report.adapters[0]?.capabilities.rootInstructions).toEqual({
      targetSupport: "unknown",
      integration: { status: "manual" },
    });

    expect(Object.isFrozen(report.adapters)).toBe(true);
    expect(
      Object.isFrozen(
        report.adapters[0]?.capabilities.rootInstructions.integration,
      ),
    ).toBe(true);
  });

  it("reports a modified managed file without changing it", async () => {
    const root = await makeRoot();
    const changed = "# Local edits stay local\n";
    await installFixture(root, { guideContent: changed });

    const report = await checkInstallation(root);

    expect(report.status).toBe("attention-required");
    expect(report.files[0]?.status).toBe("modified");
    expect(
      await import("node:fs/promises").then(({ readFile }) =>
        readFile(join(root, "docs/guide.md"), "utf8"),
      ),
    ).toBe(changed);
  });

  it("reports a missing manifest-listed file", async () => {
    const root = await makeRoot();
    await installFixture(root, { omitGuide: true });

    const report = await checkInstallation(root);

    expect(report.status).toBe("attention-required");
    expect(report.files[0]?.status).toBe("missing");
  });

  it("reports a directory at a recorded file destination as wrong-type", async () => {
    const root = await makeRoot();
    await installFixture(root);
    await rm(join(root, "docs/guide.md"));
    await mkdir(join(root, "docs/guide.md"));

    const report = await checkInstallation(root);

    expect(report.status).toBe("attention-required");
    expect(report.files[0]?.status).toBe("wrong-type");
  });

  it("reports an oversized recorded file as unsupported", async () => {
    const root = await makeRoot();
    await installFixture(root);
    await put(root, "docs/guide.md", "x".repeat(10 * 1024 * 1024 + 1));

    const report = await checkInstallation(root);

    expect(report.status).toBe("attention-required");
    expect(report.files[0]?.status).toBe("unsupported");
  });

  it("reports an unavailable managed baseline", async () => {
    const root = await makeRoot();
    await installFixture(root, { omitBaseline: true });

    const report = await checkInstallation(root);

    expect(report.status).toBe("attention-required");
    expect(
      report.issues.some((issue) => issue.code === "BASELINE_UNAVAILABLE"),
    ).toBe(true);
  });

  it("reports valid but mismatched user config metadata as attention-required", async () => {
    const root = await makeRoot();
    await installFixture(root, { configProfile: "minimal" });

    const report = await checkInstallation(root);

    expect(report.status).toBe("attention-required");
    expect(
      report.issues.some((issue) => issue.code === "CONFIG_MISMATCH"),
    ).toBe(true);
  });

  it("reports structurally invalid project config as invalid", async () => {
    const root = await makeRoot();
    await installFixture(root, { configContent: '{"schemaVersion":999}\n' });

    const report = await checkInstallation(root);

    expect(report.status).toBe("invalid");
    expect(report.issues.some((issue) => issue.code === "CONFIG_INVALID")).toBe(
      true,
    );
  });

  it("reports corrupt manifest JSON without exposing parser details", async () => {
    const root = await makeRoot();
    await mkdir(join(root, ".agent-workflow"));
    await put(root, ".agent-workflow/manifest.json", "{broken-json");

    const report = await checkInstallation(root);

    expect(report.status).toBe("invalid");
    expect(report.issues[0]?.code).toBe("MANIFEST_INVALID");
    expect(report.issues[0]?.message).not.toContain("Unexpected token");
  });

  it("does not expose file contents or raw filesystem errors", async () => {
    const root = await makeRoot();
    await installFixture(root, { guideContent: "private-content-marker\n" });

    const report = await checkInstallation(root);
    const serialized = JSON.stringify(report);

    expect(serialized).not.toContain("private-content-marker");
    expect(serialized).not.toContain("ENOENT");
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.files)).toBe(true);
    expect(Object.isFrozen(report.issues)).toBe(true);
  });
});
