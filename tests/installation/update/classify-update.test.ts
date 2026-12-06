import { describe, expect, it } from "vitest";
import {
  classifyUpdate,
  classifyUpdateFile,
} from "../../../src/installation/update/index.js";
import type { UpdateFileInput } from "../../../src/installation/update/types.js";

const hash = (value: string) => value.repeat(64).slice(0, 64);

function file(overrides: Partial<UpdateFileInput> = {}): UpdateFileInput {
  return {
    destination: "docs/guide.md",
    ownership: "managed",
    incomingOwnership: "managed",
    incomingOnly: false,
    baselineHash: hash("a"),
    currentHash: hash("a"),
    incomingHash: hash("b"),
    localState: "present",
    baselineState: "verified",
    incomingPresent: true,
    ...overrides,
  };
}

describe("classifyUpdateFile", () => {
  it("updates when only upstream changed", () => {
    expect(classifyUpdateFile(file())).toMatchObject({
      classification: "upstream-only",
      defaultAction: "update",
    });
  });

  it.each(["shared-entrypoint", "user-config"] as const)(
    "protects %s files from upstream updates",
    (ownership) => {
      expect(
        classifyUpdateFile(
          file({
            ownership,
            currentHash: hash("c"),
            incomingHash: hash("b"),
          }),
        ),
      ).toMatchObject({
        classification: "ownership-protected",
        defaultAction: "keep-local",
        allowedActions: ["keep-local", "skip", "review"],
      });
    },
  );

  it.each(["shared-entrypoint", "user-config"] as const)(
    "does not restore a missing %s file",
    (ownership) => {
      expect(classifyUpdateFile(file({
        ownership,
        localState: "missing",
        currentHash: undefined,
      }))).toMatchObject({
        classification: "ownership-protected",
        defaultAction: "keep-local",
        allowedActions: ["keep-local", "skip", "review"],
      });
    },
  );

  it("protects an incoming user-owned asset even when its destination is absent", () => {
    expect(classifyUpdateFile(file({
      ownership: "unmanaged",
      incomingOwnership: "user-owned",
      incomingOnly: true,
      localState: "missing",
      currentHash: undefined,
      baselineHash: undefined,
      baselineState: "not-applicable",
    }))).toMatchObject({
      classification: "ownership-protected",
      defaultAction: "keep-local",
      allowedActions: ["keep-local", "skip", "review"],
    });
  });

  it("offers an absent incoming managed asset as an add candidate", () => {
    expect(classifyUpdateFile(file({
      ownership: "unmanaged",
      incomingOwnership: "managed",
      incomingOnly: true,
      localState: "missing",
      currentHash: undefined,
      baselineHash: undefined,
      baselineState: "not-applicable",
    }))).toMatchObject({
      classification: "incoming-only",
      defaultAction: "add",
      allowedActions: ["add", "skip"],
    });
  });

  it("reports an existing unowned incoming destination as a conflict", () => {
    expect(classifyUpdateFile(file({
      ownership: "unmanaged",
      incomingOwnership: "managed",
      incomingOnly: true,
      localState: "present",
      currentHash: hash("c"),
      baselineHash: undefined,
      baselineState: "not-applicable",
    }))).toMatchObject({
      classification: "destination-conflict",
      defaultAction: "keep-local",
      allowedActions: ["keep-local", "skip", "review"],
    });
  });

  it.each(["shared-entrypoint", "user-config"] as const)(
    "does not baseline-sync converged %s files",
    (ownership) => {
      expect(
        classifyUpdateFile(
          file({
            ownership,
            currentHash: hash("c"),
            incomingHash: hash("c"),
          }),
        ),
      ).toMatchObject({
        classification: "ownership-protected",
        defaultAction: "keep-local",
        allowedActions: ["keep-local", "skip", "review"],
      });
    },
  );

  it("protects an installed managed destination when incoming ownership becomes user-controlled", () => {
    expect(classifyUpdateFile(file({ incomingOwnership: "user-config" }))).toMatchObject({
      classification: "ownership-protected",
      defaultAction: "keep-local",
      allowedActions: ["keep-local", "skip", "review"],
    });
  });

  it("preserves local content when only local changed", () => {
    expect(
      classifyUpdateFile(
        file({
          currentHash: hash("c"),
          incomingHash: hash("a"),
        }),
      ),
    ).toMatchObject({
      classification: "local-only",
      defaultAction: "keep-local",
    });
  });

  it("asks for a decision when both sides changed differently", () => {
    expect(
      classifyUpdateFile(
        file({
          currentHash: hash("c"),
          incomingHash: hash("b"),
        }),
      ),
    ).toMatchObject({
      classification: "both-changed",
      defaultAction: "keep-local",
      allowedActions: ["keep-local", "update", "skip", "review"],
    });
  });

  it("does nothing when neither side changed", () => {
    expect(
      classifyUpdateFile(
        file({
          incomingHash: hash("a"),
        }),
      ),
    ).toMatchObject({
      classification: "unchanged",
      defaultAction: "none",
    });
  });

  it("does nothing when local, baseline, and upstream are identical", () => {
    expect(
      classifyUpdateFile(
        file({
          baselineHash: hash("a"),
          currentHash: hash("a"),
          incomingHash: hash("a"),
        }),
      ),
    ).toMatchObject({
      classification: "unchanged",
      defaultAction: "none",
      allowedActions: ["none"],
    });
  });

  it("advances the baseline when local and incoming content have converged", () => {
    expect(
      classifyUpdateFile(
        file({
          currentHash: hash("c"),
          incomingHash: hash("c"),
        }),
      ),
    ).toMatchObject({
      classification: "converged",
      defaultAction: "sync-baseline",
    });
  });

  it("compares valid hashes case-insensitively", () => {
    expect(
      classifyUpdateFile(
        file({
          currentHash: hash("c").toUpperCase(),
          incomingHash: hash("c"),
        }),
      ),
    ).toMatchObject({
      classification: "converged",
      defaultAction: "sync-baseline",
    });
  });

  it("can advance a missing baseline when local bytes already match upstream", () => {
    expect(
      classifyUpdateFile(
        file({
          currentHash: hash("c"),
          incomingHash: hash("c"),
          baselineState: "missing",
          baselineHash: undefined,
        }),
      ),
    ).toMatchObject({
      classification: "converged",
      defaultAction: "sync-baseline",
    });
  });

  it("requires an explicit choice to restore a missing file", () => {
    expect(
      classifyUpdateFile(
        file({
          localState: "missing",
          currentHash: undefined,
        }),
      ),
    ).toMatchObject({
      classification: "missing",
      defaultAction: "skip",
      allowedActions: ["restore", "skip", "review"],
    });
  });

  it("offers explicit restoration when the baseline is unavailable", () => {
    expect(
      classifyUpdateFile(
        file({
          localState: "missing",
          currentHash: undefined,
          baselineState: "missing",
          baselineHash: undefined,
        }),
      ),
    ).toMatchObject({
      classification: "missing",
      defaultAction: "skip",
      allowedActions: ["restore", "skip", "review"],
    });
  });

  it("does not restore when upstream no longer contains the file", () => {
    expect(
      classifyUpdateFile(
        file({
          localState: "missing",
          currentHash: undefined,
          incomingPresent: false,
          incomingHash: undefined,
        }),
      ),
    ).toMatchObject({
      classification: "missing",
      defaultAction: "skip",
      allowedActions: ["skip", "review"],
    });
  });

  it("preserves a local file removed upstream", () => {
    expect(
      classifyUpdateFile(
        file({
          currentHash: hash("a"),
          incomingPresent: false,
          incomingHash: undefined,
        }),
      ),
    ).toMatchObject({
      classification: "upstream-removed",
      defaultAction: "keep-local",
    });
  });

  it("requires review when the baseline is invalid for an existing file", () => {
    expect(
      classifyUpdateFile(file({ baselineState: "invalid" })),
    ).toMatchObject({
      classification: "baseline-unavailable",
      defaultAction: "review",
    });
  });

  it("requires review when the baseline is unavailable for an existing file", () => {
    expect(
      classifyUpdateFile(
        file({
          baselineState: "missing",
        }),
      ),
    ).toMatchObject({
      classification: "baseline-unavailable",
      defaultAction: "review",
    });
  });

  it("rejects an absent incoming file that unexpectedly has a hash", () => {
    expect(
      classifyUpdateFile(
        file({
          incomingPresent: false,
          incomingHash: hash("b"),
        }),
      ),
    ).toMatchObject({
      classification: "uninspectable",
      defaultAction: "review",
    });
  });

  it("rejects a present incoming file without a hash", () => {
    expect(
      classifyUpdateFile(
        file({
          incomingPresent: true,
          incomingHash: undefined,
        }),
      ),
    ).toMatchObject({
      classification: "uninspectable",
      defaultAction: "review",
    });
  });

  it("rejects a present incoming file with a malformed hash", () => {
    expect(
      classifyUpdateFile(
        file({
          incomingPresent: true,
          incomingHash: "not-a-hash",
        }),
      ),
    ).toMatchObject({
      classification: "uninspectable",
      defaultAction: "review",
    });
  });

  it.each(["unreadable", "unsupported", "unsafe-path", "wrong-type"] as const)(
    "does not treat %s as a missing file",
    (localState) => {
      expect(classifyUpdateFile(file({ localState }))).toMatchObject({
        classification: "uninspectable",
        defaultAction: "review",
      });
    },
  );

  it("rejects malformed local hashes conservatively", () => {
    expect(
      classifyUpdateFile(
        file({
          currentHash: "not-a-hash",
        }),
      ),
    ).toMatchObject({
      classification: "uninspectable",
      defaultAction: "review",
    });
  });

  it("rejects malformed baseline hashes conservatively", () => {
    expect(
      classifyUpdateFile(
        file({
          baselineHash: "not-a-hash",
        }),
      ),
    ).toMatchObject({
      classification: "baseline-unavailable",
      defaultAction: "review",
    });
  });

  it("requires review when local content matches upstream but the baseline is invalid", () => {
    expect(
      classifyUpdateFile(
        file({
          currentHash: hash("c"),
          incomingHash: hash("c"),
          baselineState: "invalid",
          baselineHash: undefined,
        }),
      ),
    ).toMatchObject({
      classification: "baseline-unavailable",
      defaultAction: "review",
    });
  });
});

describe("classifyUpdate", () => {
  it("returns a deterministic summary", () => {
    const result = classifyUpdate([
      file({ destination: "a.md" }),
      file({
        destination: "b.md",
        currentHash: hash("c"),
        incomingHash: hash("a"),
      }),
      file({
        destination: "c.md",
        ownership: "shared-entrypoint",
      }),
      file({
        destination: "d.md",
        ownership: "unmanaged",
        incomingOwnership: "managed",
        incomingOnly: true,
        localState: "missing",
        currentHash: undefined,
        baselineHash: undefined,
        baselineState: "not-applicable",
      }),
      file({
        destination: "e.md",
        ownership: "unmanaged",
        incomingOwnership: "managed",
        incomingOnly: true,
        localState: "present",
        currentHash: hash("d"),
        baselineHash: undefined,
        baselineState: "not-applicable",
      }),
    ]);

    expect(result.summary).toMatchObject({
      "upstream-only": 1,
      "local-only": 1,
      "ownership-protected": 1,
      "incoming-only": 1,
      "destination-conflict": 1,
    });
  });

  it("rejects duplicate and case-colliding destinations", () => {
    expect(() =>
      classifyUpdate([
        file({ destination: "Docs/Guide.md" }),
        file({ destination: "docs/guide.md" }),
      ]),
    ).toThrow(/Duplicate or case-colliding/);
  });
});
