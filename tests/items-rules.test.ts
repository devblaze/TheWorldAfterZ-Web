import { describe, expect, it } from "vitest";
import seed from "@/lib/items/seed.v1.json";
import { catalogHash, parseSeed, type SeedFile } from "@/lib/items/catalog";
import {
  BAKED_WEAPONS, BATTERY_ITEMS, canonicalCatalogJson, CatalogItem, CatalogSettings, checkCatalog, createViolations, ItemFields, ITEM_LIMITS,
  lockedChanges, SCHEMA_VERSION, type CatalogPayload,
} from "@/lib/items/schema";

/**
 * Game rules confirmed by Unity Developer (game main 3dfae383, CONTRACT_ANSWERS.md) and the pinned hash form
 * (docs/items/CONTRACT.md section 3.6). The test vectors here are the ones the game's ItemCatalog.ComputeHash must match.
 */

const seeded = () => {
  const r = parseSeed(seed as SeedFile);
  if (!r.ok) throw new Error("seed invalid");
  return r.payload;
};
const fieldsOf = (it: CatalogItem): ItemFields =>
  Object.fromEntries(Object.entries(it).filter(([k]) => !["id", "netIndex", "enabled"].includes(k))) as ItemFields;
const byId = (p: CatalogPayload, id: string) => p.items.find((i) => i.id === id)!;

describe("canonical catalog hash (test vectors for the game)", () => {
  const items = [
    CatalogItem.parse({ id: "food_beans", netIndex: 0, enabled: true, displayName: "Beans \"Café\"", description: "Line one\nline two / ½", category: "food", weightKg: 0.4, stackMax: 10, size: { w: 1, h: 1 }, handsOnly: false, durabilityMax: null, ammoType: null, grantsMod: null, effects: [{ type: "water", amount: 2.5 }, { type: "food", amount: 30 }], wearable: null, container: null }),
    CatalogItem.parse({ id: "cloth_jacket", netIndex: 1, enabled: false, displayName: "Jacket", description: "", category: "clothing", weightKg: 1.25, stackMax: 1, size: { w: 3, h: 2 }, handsOnly: false, durabilityMax: 500, ammoType: null, grantsMod: null, effects: [], wearable: { slot: "body", insulationC: 6, waterproofing: 0.1, wetnessAbsorption: null, carryBonusKg: 0, slotBonus: 0 }, container: { w: 2, h: 2, maxWeightKg: null } }),
  ];
  const settings = { barePockets: { w: 2, h: 2 }, maxClothingInsulationC: 30, baseCarryKg: 25, baseSlots: 18 };
  const vector = { schemaVersion: SCHEMA_VERSION, settings, items } as CatalogPayload;
  const CANONICAL =
    '{"items":[{"ammoType":null,"category":"food","container":null,"description":"Line one\\nline two / ½","displayName":"Beans \\"Café\\"","durabilityMax":null,"effects":[{"amount":30,"type":"food"},{"amount":2.5,"type":"water"}],"enabled":true,"grantsMod":null,"handsOnly":false,"id":"food_beans","netIndex":0,"size":{"h":1,"w":1},"stackMax":10,"wearable":null,"weightKg":0.4},' +
    '{"ammoType":null,"category":"clothing","container":{"h":2,"maxWeightKg":null,"w":2},"description":"","displayName":"Jacket","durabilityMax":500,"effects":[],"enabled":false,"grantsMod":null,"handsOnly":false,"id":"cloth_jacket","netIndex":1,"size":{"h":2,"w":3},"stackMax":1,"wearable":{"carryBonusKg":0,"insulationC":6,"slot":"body","slotBonus":0,"waterproofing":0.1,"wetnessAbsorption":null},"weightKg":1.25}],' +
    '"schemaVersion":1,"settings":{"barePockets":{"h":2,"w":2},"baseCarryKg":25,"baseSlots":18,"maxClothingInsulationC":30}}';

  it("vector 1: two items, escapes, non-ASCII, nulls kept, integers without .0", () => {
    expect(canonicalCatalogJson({ schemaVersion: vector.schemaVersion, settings: vector.settings, items: vector.items })).toBe(CANONICAL);
    expect(catalogHash(vector)).toBe("60afdd493d07abd3c649cbc19efc47eabff1596003555c96be6b2da8d6521a9e");
  });

  it("vector 2: the committed seed hashes to the value the game computed at d19e76b92 (Gitea PR #7, 87 items)", () => {
    expect(catalogHash(seeded())).toBe("062356206817d4b8e924a4e15898dd2ae9505a94e2f4639ec97650204355f9cb");
  });

  it("sorts items by netIndex, drops _ keys, ignores version/publishedAt, sorts keys by code point", () => {
    expect(catalogHash({ ...vector, items: [items[1], items[0]] })).toBe(catalogHash(vector));
    expect(catalogHash({ ...vector, version: 9, publishedAt: "x" } as CatalogPayload)).toBe(catalogHash(vector));
    expect(canonicalCatalogJson({ _x: 1, b: [1.5, null], a: { "é": 1, Z: 2, z: 3 } })).toBe('{"a":{"Z":2,"z":3,"é":1},"b":[1.5,null]}');
    expect(canonicalCatalogJson({ big: 1e21, small: 0.001, neg: -0 })).toBe('{"big":1e+21,"neg":0,"small":0.001}');
    expect(() => canonicalCatalogJson({ x: Number.NaN })).toThrow();
  });

  it("rejects control characters other than \\n in descriptions (keeps the C# escaping identical)", () => {
    const f = fieldsOf(items[0]);
    expect(ItemFields.safeParse({ ...f, description: "a\nb" }).success).toBe(true);
    expect(ItemFields.safeParse({ ...f, description: "a\tb" }).success).toBe(false);
    expect(ItemFields.safeParse({ ...f, description: "a\r\nb" }).success).toBe(false);
  });
});

describe("limits confirmed by Unity", () => {
  const food = fieldsOf(byId(seeded(), "food_canned"));
  it("stackMax 1..999, displayName <= 48, weightKg <= 200, effect amount <= 100, bleed levels <= 3", () => {
    expect(ITEM_LIMITS.stackMax).toBe(999);
    expect(ItemFields.safeParse({ ...food, stackMax: 999 }).success).toBe(true);
    expect(ItemFields.safeParse({ ...food, stackMax: 1000 }).success).toBe(false);
    expect(ItemFields.safeParse({ ...food, displayName: "x".repeat(48) }).success).toBe(true);
    expect(ItemFields.safeParse({ ...food, displayName: "x".repeat(49) }).success).toBe(false);
    expect(ItemFields.safeParse({ ...food, weightKg: 201 }).success).toBe(false);
    expect(ItemFields.safeParse({ ...food, effects: [{ type: "food", amount: 100 }] }).success).toBe(true);
    expect(ItemFields.safeParse({ ...food, effects: [{ type: "food", amount: 101 }] }).success).toBe(false);
    const med = { ...food, category: "medical" };
    expect(ItemFields.safeParse({ ...med, effects: [{ type: "stop_bleeding", levels: 3, chance: 1 }] }).success).toBe(true);
    expect(ItemFields.safeParse({ ...med, effects: [{ type: "stop_bleeding", levels: 4, chance: 1 }] }).success).toBe(false);
  });

  it("hydration (water effect) is -100..100 and never 0; food/heal stay 0 < amount <= 100", () => {
    const water = (amount: number) => ItemFields.safeParse({ ...food, effects: [{ type: "water", amount }] }).success;
    for (const v of [-100, -5, 4, 100]) expect(water(v)).toBe(true);
    for (const v of [0, -0, -100.5, 100.5, 101, -101]) expect(water(v)).toBe(false);
    const med = { ...food, category: "medical" };
    for (const type of ["food", "heal"]) for (const amount of [0, -5, 100.5]) expect(ItemFields.safeParse({ ...med, effects: [{ type, amount }] }).success).toBe(false);
    expect(ItemFields.safeParse({ ...food, effects: [{ type: "food", amount: 20 }, { type: "water", amount: -5 }] }).success).toBe(true);
    expect(ItemFields.safeParse({ ...med, effects: [{ type: "heal", amount: 15 }, { type: "water", amount: 10 }] }).success).toBe(true);
    expect(ItemFields.safeParse({ ...food, effects: [{ type: "water", amount: 10 }, { type: "water", amount: -5 }] }).success).toBe(false);
  });

  it("seed hydration defaults: salty jerky dries you out, water items unchanged", () => {
    const water = (id: string) => byId(seeded(), id).effects.find((e) => e.type === "water");
    expect([water("food_canned"), water("food_canned_large"), water("food_meat_raw"), water("food_jerky")].map((e) => e && "amount" in e && e.amount)).toEqual([10, 15, 4, -5]);
    expect(byId(seeded(), "food_jerky").effects.map((e) => e.type)).toEqual(["food", "water"]);
    expect(seeded().items.filter((i) => i.category === "water").every((i) => i.effects.length === 1 && i.effects[0].type === "water")).toBe(true);
  });

  it("netIndex is int16 0..32766 (-1 is the wire's empty slot)", () => {
    expect(ITEM_LIMITS.netIndexMax).toBe(32766);
  });

  it("settings ranges: baseCarryKg 5..200, bare pockets 1..6, insulation cap 0..60; wetnessAbsorption any value >= 0", () => {
    const s = seeded().settings;
    expect(CatalogSettings.safeParse({ ...s, baseCarryKg: 4 }).success).toBe(false);
    expect(CatalogSettings.safeParse({ ...s, baseCarryKg: 200 }).success).toBe(true);
    expect(CatalogSettings.safeParse({ ...s, barePockets: { w: 7, h: 2 } }).success).toBe(false);
    expect(CatalogSettings.safeParse({ ...s, maxClothingInsulationC: 61 }).success).toBe(false);
    const jacket = fieldsOf(seeded().items.find((i) => i.wearable)!);
    expect(ItemFields.safeParse({ ...jacket, wearable: { ...jacket.wearable!, wetnessAbsorption: 0 } }).success).toBe(true);
    expect(ItemFields.safeParse({ ...jacket, wearable: { ...jacket.wearable!, wetnessAbsorption: 5 } }).success).toBe(true);
    expect(ItemFields.safeParse({ ...jacket, wearable: { ...jacket.wearable!, wetnessAbsorption: -0.1 } }).success).toBe(false);
  });

  it("warns above 8 cells per side (the UI is tuned for 6x4) without blocking", () => {
    const p = seeded();
    const tool = p.items.find((i) => i.category === "tool" && !i.wearable)!;
    const big = { ...p, items: p.items.map((i) => (i.id === tool.id ? { ...i, size: { w: 9, h: 1 } } : i)) };
    const r = checkCatalog(big, p);
    expect(r.errors).toEqual([]);
    expect(r.warnings.join("|")).toContain(`${tool.id}: 9x1 is larger than the inventory UI is tuned for`);
  });
});

describe("game rules (publish gate and edit locks)", () => {
  it("the seed has exactly the 9 baked weapons at netIndex 0..7 and 85 and the 4 battery items at 1000", () => {
    const p = seeded();
    expect(p.items.filter((i) => i.category === "weapon").map((i) => i.id)).toEqual([...BAKED_WEAPONS]);
    expect(p.items.slice(0, 8).map((i) => i.id)).toEqual(BAKED_WEAPONS.slice(0, 8));
    expect(byId(p, "weapon_crowbar").netIndex).toBe(85);
    for (const id of BATTERY_ITEMS) expect(byId(p, id).durabilityMax).toBe(1000);
    expect(checkCatalog(p, null).errors).toEqual([]);
  });

  it("publish gate: battery items must keep durabilityMax 1000", () => {
    const p = seeded();
    const bad = { ...p, items: p.items.map((i) => (i.id === "cloth_nvg" ? { ...i, durabilityMax: 900 } : i)) };
    expect(checkCatalog(bad, p).errors.join()).toMatch(/cloth_nvg: durabilityMax must stay 1000/);
  });

  it("publish gate: weapon category is reserved for the baked weapons, both ways", () => {
    const p = seeded();
    const notWeapon = { ...p, items: p.items.map((i) => (i.id === "weapon_knife" ? { ...i, category: "tool" as const, ammoType: null } : i)) };
    expect(checkCatalog(notWeapon, p).errors.join()).toMatch(/weapon_knife: category weapon is reserved/);
    const tool = p.items.find((i) => i.category === "tool" && !i.wearable && !i.container)!;
    const asWeapon = { ...p, items: p.items.map((i) => (i.id === tool.id ? { ...i, category: "weapon" as const } : i)) };
    expect(checkCatalog(asWeapon, p).errors.join()).toMatch(new RegExp(`${tool.id}: category weapon is reserved`));
  });

  it("publish gate: weapon_crowbar (baked, netIndex 85) passes as a weapon and cannot leave the category", () => {
    const p = seeded();
    expect(byId(p, "weapon_crowbar").category).toBe("weapon");
    expect(checkCatalog(p, p).errors.join()).not.toMatch(/weapon_crowbar/);
    const notWeapon = { ...p, items: p.items.map((i) => (i.id === "weapon_crowbar" ? { ...i, category: "tool" as const, ammoType: null } : i)) };
    expect(checkCatalog(notWeapon, p).errors.join()).toMatch(/weapon_crowbar: category weapon is reserved/);
  });

  it("no warmth effect on clothing (insulation lives in wearable.insulationC)", () => {
    const p = seeded();
    const coat = fieldsOf(p.items.find((i) => i.category === "clothing")!);
    const r = ItemFields.safeParse({ ...coat, effects: [{ type: "warmth", amount: 2 }] });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path.join("."))).toContain("effects");
  });

  it("weapons: only size, weight, stack, durability and ammoType are editable", () => {
    const rifle = byId(seeded(), "weapon_rifle_hunting");
    const f = fieldsOf(rifle);
    expect(lockedChanges(rifle, { ...f, size: { w: 5, h: 1 }, weightKg: 4, stackMax: 1, durabilityMax: 900, ammoType: "308" })).toEqual([]);
    expect(lockedChanges(rifle, { ...f, category: "tool" })).toEqual(["category"]);
    expect(lockedChanges(rifle, { ...f, displayName: "Laser", description: "x", handsOnly: !f.handsOnly })).toEqual(expect.arrayContaining(["displayName", "description", "handsOnly"]));
  });

  it("non-weapons can change freely, except wearable.slotBonus (legacy, read-only)", () => {
    const p = seeded();
    const pack = p.items.find((i) => i.wearable && i.wearable.slotBonus > 0)!;
    const f = fieldsOf(pack);
    expect(lockedChanges(pack, { ...f, displayName: "Big pack", weightKg: 2 })).toEqual([]);
    expect(lockedChanges(pack, { ...f, wearable: { ...f.wearable!, slotBonus: f.wearable!.slotBonus + 1 } })).toEqual(["wearable.slotBonus"]);
    const food = p.items.find((i) => i.category === "food")!;
    expect(lockedChanges(food, { ...fieldsOf(food), category: "weapon" })).toContain("category");
  });

  it("new items: no weapons, slotBonus must be 0", () => {
    const p = seeded();
    const coat = fieldsOf(p.items.find((i) => i.category === "clothing" && i.wearable)!);
    expect(createViolations({ ...coat, wearable: { ...coat.wearable!, slotBonus: 0 } })).toEqual([]);
    expect(createViolations({ ...coat, wearable: { ...coat.wearable!, slotBonus: 4 } })).toEqual(["wearable.slotBonus"]);
    expect(createViolations({ ...fieldsOf(byId(p, "weapon_pistol")) })).toEqual(["category"]);
  });
});
