import { describe, expect, it } from "vitest";
import seed from "@/lib/items/seed.v1.json";
import { catalogHash, parseSeed, stripMeta, type SeedFile } from "@/lib/items/catalog";
import { fieldSupport, normalizeCapabilities, NOT_USED_LABEL, unusedFields } from "@/lib/items/capabilities";
import {
  CatalogItem, CatalogSettings, changedFields, checkCatalog, ItemFields, ITEM_LIMITS, SCHEMA_VERSION, type CatalogPayload,
} from "@/lib/items/schema";
import { Heartbeat } from "@/lib/servers";

const base = {
  displayName: "Hiking Backpack", description: "", category: "clothing", weightKg: 1.5, stackMax: 1, size: { w: 4, h: 3 }, handsOnly: false,
  durabilityMax: null, ammoType: null, grantsMod: null, effects: [],
  wearable: { slot: "back", insulationC: 0, waterproofing: null, wetnessAbsorption: null, carryBonusKg: 25, slotBonus: 12 },
  container: { w: 4, h: 3, maxWeightKg: null },
};
const item = (o: Record<string, unknown> = {}) => ({ id: "cloth_backpack_large", netIndex: 0, enabled: true, ...base, ...o });
const issues = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) => (r.error?.issues ?? []).map((i) => i.path.join("."));

describe("item fields validation", () => {
  it("accepts a valid backpack and rounds kg to 3 decimals", () => {
    const r = ItemFields.safeParse({ ...base, weightKg: 1.23456 });
    expect(r.success).toBe(true);
    expect(r.data!.weightKg).toBe(1.235);
    expect(ItemFields.safeParse({ ...base, wearable: { ...base.wearable, slot: "vest" } }).success).toBe(true);
  });

  it("rejects unknown keys, missing keys, wrong enums and out-of-range numbers", () => {
    expect(ItemFields.safeParse({ ...base, rarity: "epic" }).success).toBe(false);
    const noEffects = Object.fromEntries(Object.entries(base).filter(([k]) => k !== "effects"));
    expect(ItemFields.safeParse(noEffects).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, category: "vehicle" }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, wearable: { ...base.wearable, slot: "belt" } }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, weightKg: -1 }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, weightKg: Number.NaN }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, stackMax: 0 }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, stackMax: 1.5 }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, size: { w: ITEM_LIMITS.sizeMax + 1, h: 1 } }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, durabilityMax: 0 }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, durabilityMax: 40000 }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, displayName: "" }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, displayName: "bad\u0007name" }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, wearable: { ...base.wearable, waterproofing: 1.5 } }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, wearable: { ...base.wearable, insulationC: 31 } }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, container: { w: 0, h: 3, maxWeightKg: null } }).success).toBe(false);
  });

  it("keeps the new nullable fields nullable and accepts values in range", () => {
    expect(ItemFields.safeParse({ ...base, wearable: { ...base.wearable, waterproofing: 0.4, wetnessAbsorption: 2 }, container: { w: 4, h: 3, maxWeightKg: 20 } }).success).toBe(true);
  });

  it("enforces the cross-field rules", () => {
    expect(issues(ItemFields.safeParse({ ...base, wearable: null }))).toContain("container");
    expect(issues(ItemFields.safeParse({ ...base, grantsMod: "optic" }))).toContain("grantsMod");
    const att = { ...base, category: "attachment", size: { w: 1, h: 1 }, wearable: null, container: null };
    for (const mod of ["optic_scope", "grip_angled", "muzzle_brake", "weapon_light", "mag_extended"]) expect(ItemFields.safeParse({ ...att, grantsMod: mod }).success).toBe(true);
    expect(issues(ItemFields.safeParse({ ...att, grantsMod: "laser" }))).toContain("grantsMod");
    expect(issues(ItemFields.safeParse({ ...base, effects: [{ type: "food", amount: 5 }] }))).toContain("effects");
    const food = { ...base, category: "food", wearable: null, container: null };
    expect(ItemFields.safeParse({ ...food, effects: [{ type: "food", amount: 5 }, { type: "food", amount: 6 }] }).success).toBe(false);
    expect(ItemFields.safeParse({ ...food, handsOnly: true, stackMax: 5 }).success).toBe(false);
    expect(ItemFields.safeParse({ ...base, category: "medical", container: null, effects: [{ type: "warmth", amount: 2 }] }).success).toBe(false);
  });

  it("validates typed effects and sorts them by type", () => {
    const med = { ...base, category: "medical", wearable: null, container: null };
    const r = ItemFields.safeParse({ ...med, effects: [{ type: "stop_bleeding", levels: 1, chance: 0.5 }, { type: "heal", amount: 15 }] });
    expect(r.success).toBe(true);
    expect(r.data!.effects.map((e) => e.type)).toEqual(["heal", "stop_bleeding"]);
    expect(ItemFields.safeParse({ ...med, effects: [{ type: "heal", amount: 0 }] }).success).toBe(false);
    expect(ItemFields.safeParse({ ...med, effects: [{ type: "stop_bleeding", levels: 1, chance: 1.5 }] }).success).toBe(false);
    expect(ItemFields.safeParse({ ...med, effects: [{ type: "radiation", amount: 1 }] }).success).toBe(false);
    expect(ItemFields.safeParse({ ...med, effects: [{ type: "heal", amount: 5, extra: 1 }] }).success).toBe(false);
  });

  it("checks catalog item ids and netIndex", () => {
    expect(CatalogItem.safeParse(item()).success).toBe(true);
    expect(CatalogItem.safeParse(item({ id: "Bad-Id" })).success).toBe(false);
    expect(CatalogItem.safeParse(item({ id: "x" })).success).toBe(false);
    expect(CatalogItem.safeParse(item({ netIndex: -1 })).success).toBe(false);
    expect(CatalogItem.safeParse(item({ netIndex: 32767 })).success).toBe(false);
  });
});

describe("catalog publish gate", () => {
  const settings = { barePockets: { w: 2, h: 2 }, maxClothingInsulationC: 30, baseCarryKg: null, baseSlots: null };
  const pay = (items: unknown[], s: unknown = settings) => ({ schemaVersion: SCHEMA_VERSION, settings: s, items }) as CatalogPayload;
  const a = CatalogItem.parse(item());
  const b = CatalogItem.parse(item({ id: "cloth_jacket", netIndex: 1, size: { w: 3, h: 2 }, wearable: { ...base.wearable, slot: "body", insulationC: 6, carryBonusKg: 0, slotBonus: 0 } }));

  it("passes a contiguous valid catalog", () => {
    expect(checkCatalog(pay([a, b]), null).errors).toEqual([]);
  });

  it("rejects gaps, duplicates, removals and netIndex changes", () => {
    expect(checkCatalog(pay([a, { ...b, netIndex: 2 }]), null).errors.join()).toMatch(/contiguous/);
    expect(checkCatalog(pay([a, { ...b, id: a.id }]), null).errors.join()).toMatch(/duplicate id/);
    expect(checkCatalog(pay([a]), pay([a, b])).errors.join()).toMatch(/cloth_jacket: removed/);
    expect(checkCatalog(pay([{ ...b, netIndex: 0 }, { ...a, netIndex: 1 }]), pay([a, b])).errors.join()).toMatch(/netIndex changed/);
  });

  it("caps worn insulation at the settings value and checks the settings block", () => {
    expect(checkCatalog(pay([a, b], { ...settings, maxClothingInsulationC: 5 }), null).errors.join()).toMatch(/cloth_jacket: insulationC above/);
    expect(checkCatalog(pay([a, b], { ...settings, barePockets: { w: 0, h: 2 } }), null).errors.join()).toMatch(/settings/);
  });

  it("warns (never blocks) on soft rules", () => {
    const tool = CatalogItem.parse(item({ id: "tool_crate", netIndex: 2, category: "tool", wearable: null, container: null, size: { w: 12, h: 12 }, ammoType: "9mm" }));
    const r = checkCatalog(pay([a, b, tool]), null);
    expect(r.errors).toEqual([]);
    expect(r.warnings.join("|")).toMatch(/tool_crate: ammoType on a tool item/);
    expect(r.warnings.join("|")).toMatch(/tool_crate: 12x12 fits no enabled container grid/);
  });

  it("hashes canonically (key order does not matter, content does)", () => {
    const p = pay([a, b]);
    const reordered = { items: p.items, settings: { baseSlots: null, baseCarryKg: null, maxClothingInsulationC: 30, barePockets: { h: 2, w: 2 } }, schemaVersion: 1 } as CatalogPayload;
    expect(catalogHash(reordered)).toBe(catalogHash(p));
    expect(catalogHash(pay([a, { ...b, weightKg: 9 }]))).not.toBe(catalogHash(p));
  });

  it("lists changed fields as dotted paths", () => {
    expect(changedFields(a as never, { ...a, weightKg: 2, wearable: { ...a.wearable!, insulationC: 3 } } as never)).toEqual(["wearable.insulationC", "weightKg"]);
    expect(changedFields(null, { x: 1 })).toEqual(["x"]);
  });
});

describe("seed.v1.json", () => {
  it("is the 87 game items in ItemDatabase order and passes the publish gate", () => {
    const r = parseSeed(seed as SeedFile);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.payload.items).toHaveLength(87);
    expect(r.payload.items.map((i) => i.netIndex)).toEqual([...Array(87).keys()]);
    expect(r.payload.items[0].id).toBe("weapon_pistol");
    expect(r.payload.items[67]).toMatchObject({ id: "cloth_vest_tactical", netIndex: 67, wearable: { slot: "vest", insulationC: 1 }, container: { w: 4, h: 2, maxWeightKg: null } });
    expect(r.payload.items[68]).toMatchObject({ id: "att_optic_scope", category: "attachment", grantsMod: "optic_scope" });
    expect(r.payload.items[85]).toMatchObject({ id: "weapon_crowbar", netIndex: 85, category: "weapon" });
    expect(r.payload.items[86].id).toBe("cloth_backpack_tactical");
    expect(checkCatalog(r.payload, null).errors).toEqual([]);
    expect(catalogHash(r.payload)).toBe("062356206817d4b8e924a4e15898dd2ae9505a94e2f4639ec97650204355f9cb"); // game d19e76b92 (Gitea PR #7)
    expect(r.payload.items.find((i) => i.id === "cloth_backpack_large")).toMatchObject({ container: { w: 4, h: 3, maxWeightKg: null }, wearable: { carryBonusKg: 25, waterproofing: null } });
    expect(JSON.stringify(r.payload)).not.toContain("_source");
    expect(CatalogSettings.parse(r.payload.settings)).toEqual({ barePockets: { w: 2, h: 2 }, maxClothingInsulationC: 30, baseCarryKg: 25, baseSlots: 18 });
  });

  it("refuses another schemaVersion and invalid items", () => {
    expect(parseSeed({ ...(seed as SeedFile), schemaVersion: 2 }).ok).toBe(false);
    const bad = { ...(seed as SeedFile), items: [{ ...(seed.items[0] as object), stackMax: 0 }] };
    expect(parseSeed(bad).ok).toBe(false);
  });

  it("strips only underscore keys", () => {
    expect(stripMeta({ _source: "x", id: "a" })).toEqual({ id: "a" });
  });
});

describe("capabilities", () => {
  it("labels optional fields not used in game until a server reports the capability", () => {
    expect(unusedFields([])).toEqual(["wearable.waterproofing", "wearable.wetnessAbsorption", "container.maxWeightKg"]);
    const s = fieldSupport([["items.v1"], ["items.v1", "items.waterproofing"]]);
    expect(s["wearable.waterproofing"]).toEqual({ used: true, label: null });
    expect(s["container.maxWeightKg"]).toEqual({ used: false, label: NOT_USED_LABEL });
    expect(normalizeCapabilities(["b", "a", "b"])).toEqual(["a", "b"]);
  });

  it("heartbeat accepts optional items_version and capabilities and rejects bad values", () => {
    const hb = { game_build: "0.59.1", build_family: "f", protocol_version: 3, server_runtime: "linux-x64", instance_nonce: "n".repeat(20), players: 0, maxPlayers: 8 };
    expect(Heartbeat.safeParse(hb).success).toBe(true);
    expect(Heartbeat.safeParse({ ...hb, items_version: 7, capabilities: ["items.v1"] }).success).toBe(true);
    expect(Heartbeat.safeParse({ ...hb, items_version: -1 }).success).toBe(false);
    expect(Heartbeat.safeParse({ ...hb, items_version: 1.5 }).success).toBe(false);
    expect(Heartbeat.safeParse({ ...hb, capabilities: ["Bad Cap"] }).success).toBe(false);
    expect(Heartbeat.safeParse({ ...hb, capabilities: Array.from({ length: 65 }, (_, i) => `c${i}`) }).success).toBe(false);
  });
});
