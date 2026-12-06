import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  inspectUpdate,
  planUpdate,
  UpdateInspectionError,
} from "../../../src/installation/update/index.js";
import type { RenderedTemplate, RenderedTemplateFile } from "../../../src/templates/renderer/types.js";

const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const installedGuide = "# Existing guide\n";
const incomingGuide = "# Updated guide\n";

function renderedFile(
  destination: string,
  ownership: RenderedTemplateFile["ownership"] = "managed",
  content = `incoming:${destination}\n`,
): RenderedTemplateFile {
  return {
    assetId: `asset-${destination}`,
    kind: "documentation",
    capabilities: [],
    scope: "shared",
    source: `core/${destination}`,
    destination,
    content,
    ownership,
  };
}

const incoming: RenderedTemplate = {
  templateId: "core",
  templateVersion: "1.1.0",
  profile: "standard",
  adapters: ["generic"],
  platform: "linux",
  files: [],
};

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function put(targetRoot: string, path: string, content: string): Promise<void> {
  const absolute = join(targetRoot, ...path.split("/"));
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, content, "utf8");
}

async function makeInstalledRoot(): Promise<string> {
  root = await realpath(await mkdtemp(join(tmpdir(), "pitcrew-update-")));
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
        installedHash: hash(installedGuide),
        baselineHash: hash(installedGuide),
        classification: "managed",
        baselinePath: ".agent-workflow/baselines/docs/guide.md",
      },
      {
        destination: "AGENTS.md",
        sourcePath: "core/AGENTS.md",
        installedHash: hash("installed entrypoint"),
        classification: "shared-entrypoint",
      },
    ],
    createdDirectories: [],
    skippedConflicts: [],
  };
  await put(root, "docs/guide.md", installedGuide);
  await put(root, ".agent-workflow/baselines/docs/guide.md", installedGuide);
  await put(root, ".agent-workflow/manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  await put(root, "docs/conflict.md", "user-owned bytes\n");
  return root;
}

describe("inspectUpdate", () => {
  it("rejects a project without an existing Pitcrew installation", async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "pitcrew-update-")));

    await expect(inspectUpdate(root, incoming)).rejects.toMatchObject({
      name: "UpdateInspectionError",
      code: "NOT_INSTALLED",
    } satisfies Partial<UpdateInspectionError>);
  });

  it("includes absent incoming managed assets as add candidates and protects existing unmanaged destinations", async () => {
    const targetRoot = await makeInstalledRoot();
    const report = await inspectUpdate(targetRoot, {
      ...incoming,
      files: [
        renderedFile("docs/guide.md", "managed", incomingGuide),
        renderedFile("docs/new.md"),
        renderedFile("docs/conflict.md"),
        renderedFile("AGENTS.md", "shared-entrypoint"),
        renderedFile(".agent-workflow/custom-config.json", "user-config"),
      ],
    });
    const plan = planUpdate(report);
    const byPath = new Map(report.files.map((file) => [file.destination, file]));

    expect(byPath.get("docs/new.md")).toMatchObject({
      incomingOnly: true,
      ownership: "unmanaged",
      incomingOwnership: "managed",
      localState: "missing",
      decision: { classification: "incoming-only", defaultAction: "add", allowedActions: ["add", "skip"] },
    });
    expect(byPath.get("docs/conflict.md")).toMatchObject({
      incomingOnly: true,
      localState: "present",
      decision: { classification: "destination-conflict", defaultAction: "keep-local" },
    });
    expect(byPath.get("AGENTS.md")).toMatchObject({
      incomingOnly: false,
      localState: "missing",
      decision: { classification: "ownership-protected", defaultAction: "keep-local" },
    });
    expect(byPath.get(".agent-workflow/custom-config.json")).toMatchObject({
      incomingOnly: true,
      localState: "missing",
      decision: { classification: "ownership-protected", defaultAction: "keep-local" },
    });
    expect(plan.operations).toContainEqual(expect.objectContaining({
      destination: "docs/new.md",
      action: "add",
      sourcePath: "core/docs/new.md",
      ownership: "managed",
      approval: "required",
    }));
    expect(plan.operations.some((operation) => operation.destination === "AGENTS.md" || operation.destination === ".agent-workflow/custom-config.json")).toBe(false);
    expect(plan.conflicts).toContain("docs/conflict.md");
    expect(plan.operations.some((operation) => operation.destination === "docs/conflict.md")).toBe(false);
    expect(await readFile(join(targetRoot, "docs/conflict.md"), "utf8")).toBe("user-owned bytes\n");
  });

  it("rejects unsafe, sensitive, reserved, oversized, and colliding incoming paths", async () => {
    const targetRoot = await makeInstalledRoot();
    const invalidFiles = [
      [renderedFile("../outside.md")],
      [renderedFile(".env.local")],
      [renderedFile(".agent-workflow/config.json")],
      [renderedFile(".agent-workflow/manifest.json")],
      [{ ...renderedFile("docs/bad-source.md"), source: "../outside.md" }],
      [renderedFile("large.md", "managed", "x".repeat(10 * 1024 * 1024 + 1))],
      [renderedFile("docs", "managed"), renderedFile("docs/child.md", "managed")],
    ];

    for (const files of invalidFiles) {
      await expect(inspectUpdate(targetRoot, { ...incoming, files }))
        .rejects.toMatchObject({ name: "UpdateInspectionError", code: "INVALID_INPUT" });
    }
  });

  it("rejects an incoming template above the supported file-count limit", async () => {
    const targetRoot = await makeInstalledRoot();
    const duplicate = renderedFile("unused.md");

    await expect(inspectUpdate(targetRoot, {
      ...incoming,
      files: Array(10_001).fill(duplicate),
    })).rejects.toMatchObject({ name: "UpdateInspectionError", code: "INVALID_INPUT" });
  });

  it("rejects aggregate incoming payloads above the bounded planning limit", async () => {
    const targetRoot = await makeInstalledRoot();
    const content = "x".repeat(10 * 1024 * 1024);
    const files = Array.from({ length: 11 }, (_, index) => renderedFile(`docs/large-${index}.md`, "managed", content));

    await expect(inspectUpdate(targetRoot, { ...incoming, files }))
      .rejects.toMatchObject({ name: "UpdateInspectionError", code: "INVALID_INPUT" });
  });

  it("rejects aggregate source and destination path complexity above the planning limit", async () => {
    const targetRoot = await makeInstalledRoot();
    const files = Array.from({ length: 5_001 }, (_, index) => {
      const suffix = `asset-${index}.md`;
      const destination = `a/b/c/d/e/f/g/h/i/${suffix}`;
      const source = `src/a/b/c/d/e/f/g/h/${suffix}`;
      return { ...renderedFile(destination), source };
    });

    await expect(inspectUpdate(targetRoot, { ...incoming, files }))
      .rejects.toMatchObject({ name: "UpdateInspectionError", code: "INVALID_INPUT" });
  });

  it("classifies many incoming assets in one directory without repeating an unbounded scan", async () => {
    const targetRoot = await makeInstalledRoot();
    const files = Array.from({ length: 200 }, (_, index) => renderedFile(`docs/new-${index}.md`));

    const report = await inspectUpdate(targetRoot, { ...incoming, files });

    expect(report.files).toHaveLength(202);
    expect(report.files.filter((file) => file.decision.classification === "incoming-only")).toHaveLength(200);
  });

  it("rejects case changes for an installed destination", async () => {
    const targetRoot = await makeInstalledRoot();
    await expect(inspectUpdate(targetRoot, {
      ...incoming,
      files: [renderedFile("docs/Guide.md", "managed", incomingGuide)],
    })).rejects.toMatchObject({ name: "UpdateInspectionError", code: "INVALID_INPUT" });
  });

  it("classifies a differently-cased unmanifested destination as a conflict", async () => {
    const targetRoot = await makeInstalledRoot();
    await put(targetRoot, "docs/Manual.md", "existing bytes\n");

    const report = await inspectUpdate(targetRoot, {
      ...incoming,
      files: [renderedFile("docs/manual.md")],
    });
    const plan = planUpdate(report);

    expect(report.files.find((file) => file.destination === "docs/manual.md")).toMatchObject({
      localState: "case-collision",
      decision: { classification: "destination-conflict", defaultAction: "keep-local" },
    });
    expect(plan.conflicts).toEqual(["docs/manual.md"]);
    expect(plan.operations).toEqual([]);
    expect(await readFile(join(targetRoot, "docs/Manual.md"), "utf8")).toBe("existing bytes\n");
  });

  it("classifies a file occupying an incoming destination's parent as a conflict", async () => {
    const targetRoot = await makeInstalledRoot();
    await put(targetRoot, "docs/occupied", "existing bytes\n");

    const report = await inspectUpdate(targetRoot, {
      ...incoming,
      files: [renderedFile("docs/occupied/child.md")],
    });
    const plan = planUpdate(report);

    expect(report.files.find((file) => file.destination === "docs/occupied/child.md")).toMatchObject({
      localState: "ancestor-conflict",
      decision: { classification: "destination-conflict" },
    });
    expect(plan.conflicts).toEqual(["docs/occupied/child.md"]);
    expect(plan.operations).toEqual([]);
  });

  it("does not traverse symlinked parents while inspecting incoming destinations", async () => {
    const targetRoot = await makeInstalledRoot();
    const outside = join(targetRoot, "outside");
    await mkdir(outside);
    await symlink(outside, join(targetRoot, "docs", "linked"), "dir");

    const report = await inspectUpdate(targetRoot, {
      ...incoming,
      files: [renderedFile("docs/linked/new.md")],
    });
    const plan = planUpdate(report);

    expect(report.files.find((file) => file.destination === "docs/linked/new.md")).toMatchObject({
      localState: "unsafe-path",
      decision: { classification: "uninspectable" },
    });
    expect(plan.operations).toEqual([]);
  });
});
