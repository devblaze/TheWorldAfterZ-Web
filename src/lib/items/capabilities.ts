import type { Prisma } from "@prisma/client";

/**
 * Capabilities a dedicated server reports in its heartbeat (`capabilities`, optional string array), stored on
 * OfficialServer.capabilities. The admin UI uses them to label catalog fields the game does not use yet.
 * Names confirmed by Unity Developer (TWAZ-104): the game sends items.v1 first and each field capability only once it
 * applies that field. Keep them here only.
 */
export const CAPABILITY = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
export const CAPABILITIES_MAX = 64;

export const ITEM_CAPABILITIES = {
  /** The server loads the item catalog, schemaVersion 1. */
  catalogV1: "items.v1",
  waterproofing: "items.waterproofing",
  wetnessAbsorption: "items.wetness_absorption",
  containerMaxWeight: "items.container_max_weight",
} as const;

/** Catalog fields that exist in the contract but need game logic that may not exist yet, with the capability that says it does. */
export const OPTIONAL_FIELDS = {
  "wearable.waterproofing": ITEM_CAPABILITIES.waterproofing,
  "wearable.wetnessAbsorption": ITEM_CAPABILITIES.wetnessAbsorption,
  "container.maxWeightKg": ITEM_CAPABILITIES.containerMaxWeight,
} as const;
export type OptionalField = keyof typeof OPTIONAL_FIELDS;

export const NOT_USED_LABEL = "not used in game yet";

/** Sorted, de-duplicated. */
export const normalizeCapabilities = (caps: readonly string[]) => [...new Set(caps)].sort();

/**
 * Per optional field: used when at least one of the given servers reports its capability. Pass the capabilities of the
 * servers that matter (activeServerCapabilities()). Empty list = nothing is used.
 */
export function fieldSupport(serverCaps: readonly (readonly string[])[]): Record<OptionalField, { used: boolean; label: string | null }> {
  const all = new Set(serverCaps.flat());
  return Object.fromEntries(
    (Object.entries(OPTIONAL_FIELDS) as [OptionalField, string][]).map(([field, cap]) => [field, all.has(cap) ? { used: true, label: null } : { used: false, label: NOT_USED_LABEL }]),
  ) as Record<OptionalField, { used: boolean; label: string | null }>;
}

/** Fields to label "not used in game yet". */
export const unusedFields = (serverCaps: readonly (readonly string[])[]): OptionalField[] =>
  (Object.entries(fieldSupport(serverCaps)) as [OptionalField, { used: boolean }][]).filter(([, v]) => !v.used).map(([k]) => k);

/** Capabilities of ACTIVE servers that sent a heartbeat within `withinMs` (default 24 h). */
export async function activeServerCapabilities(db: Prisma.TransactionClient, withinMs = 24 * 3600e3, now = Date.now()): Promise<string[][]> {
  const rows = await db.officialServer.findMany({
    where: { status: "ACTIVE", lastHeartbeatAt: { gte: new Date(now - withinMs) } },
    select: { capabilities: true },
  });
  return rows.map((r) => r.capabilities);
}
