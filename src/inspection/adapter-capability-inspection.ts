import { listAdapters } from "../adapters/registry.js";
import type {
  AdapterCapabilities,
  AdapterId,
  AdapterMetadata,
} from "../adapters/types.js";

export interface AdapterCapabilityInspection {
  readonly id: AdapterId;
  readonly metadata: AdapterMetadata;
  readonly capabilities: AdapterCapabilities;
}

/**
 * Return immutable capability metadata for only the adapters selected by
 * the validated installation manifest. This is informational and performs
 * no adapter execution or environment inspection.
 */
export function inspectAdapterCapabilities(
  selectedAdapterIds: readonly AdapterId[],
): readonly AdapterCapabilityInspection[] {
  const registry = new Map(
    listAdapters().map((adapter) => [adapter.id, adapter]),
  );

  const result = selectedAdapterIds.map((id) => {
    const adapter = registry.get(id);

    if (!adapter) {
      throw new Error("Installation references an unknown adapter.");
    }

    const capabilities = Object.fromEntries(
      Object.entries(adapter.capabilities).map(([key, capability]) => [
        key,
        Object.freeze({
          targetSupport: capability.targetSupport,
          integration: Object.freeze({ ...capability.integration }),
        }),
      ]),
    ) as AdapterCapabilities;

    return Object.freeze({
      id: adapter.id,
      metadata: Object.freeze({ ...adapter.metadata }),
      capabilities: Object.freeze(capabilities),
    });
  });

  return Object.freeze(result);
}
