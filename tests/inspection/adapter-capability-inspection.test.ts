import { describe, expect, it } from "vitest";
import { inspectAdapterCapabilities } from "../../src/inspection/adapter-capability-inspection.js";

describe("inspectAdapterCapabilities", () => {
  it("returns only selected adapters in the supplied order", () => {
    const result = inspectAdapterCapabilities(["opencode", "claude"]);

    expect(result.map((adapter) => adapter.id)).toEqual(["opencode", "claude"]);

    expect(result[0]?.metadata.displayName).toBe("OpenCode");
    expect(result[1]?.metadata.displayName).toBe("Claude Code");
  });

  it("keeps target support separate from Pitcrew integration", () => {
    const [generic] = inspectAdapterCapabilities(["generic"]);

    expect(generic?.capabilities.rootInstructions).toEqual({
      targetSupport: "unknown",
      integration: { status: "manual" },
    });

    const [claude] = inspectAdapterCapabilities(["claude"]);

    expect(claude?.capabilities.hooks).toEqual({
      targetSupport: "supported",
      integration: { status: "notImplemented" },
    });
  });

  it("reports shared integration without implying native integration", () => {
    const [codex] = inspectAdapterCapabilities(["codex"]);

    expect(codex?.capabilities.rootInstructions).toEqual({
      targetSupport: "supported",
      integration: { status: "shared" },
    });
  });

  it("deep-freezes the result and nested metadata", () => {
    const [adapter] = inspectAdapterCapabilities(["claude"]);

    expect(Object.isFrozen(adapter)).toBe(true);
    expect(Object.isFrozen(adapter?.metadata)).toBe(true);
    expect(Object.isFrozen(adapter?.capabilities)).toBe(true);
    expect(Object.isFrozen(adapter?.capabilities.rootInstructions)).toBe(true);
    expect(
      Object.isFrozen(adapter?.capabilities.rootInstructions.integration),
    ).toBe(true);
  });

  it("returns an immutable empty list when no adapters are selected", () => {
    const result = inspectAdapterCapabilities([]);

    expect(result).toEqual([]);
    expect(Object.isFrozen(result)).toBe(true);
  });
});
