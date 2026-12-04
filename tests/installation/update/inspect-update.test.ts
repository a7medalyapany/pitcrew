import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  inspectUpdate,
  UpdateInspectionError,
} from "../../../src/installation/update/index.js";
import type { RenderedTemplate } from "../../../src/templates/renderer/types.js";

const incoming: RenderedTemplate = {
  templateId: "standard",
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

describe("inspectUpdate", () => {
  it("rejects a project without an existing Pitcrew installation", async () => {
    root = await mkdtemp(join(tmpdir(), "pitcrew-update-"));
    const canonicalRoot = await realpath(root);
    root = canonicalRoot;

    await expect(inspectUpdate(canonicalRoot, incoming)).rejects.toMatchObject({
      name: "UpdateInspectionError",
      code: "NOT_INSTALLED",
    } satisfies Partial<UpdateInspectionError>);
  });
});
