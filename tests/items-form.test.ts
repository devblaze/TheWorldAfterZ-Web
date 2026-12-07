import { describe, expect, it } from "vitest";
import seed from "@/lib/items/seed.v1.json";
import { parseSeed, type SeedFile } from "@/lib/items/catalog";
import {
  editableFor, EMPTY_FORM, errorMessage, filterItems, fromForm, hydrationPath, issuesByField, num, parseFilters, revisionDiff, toForm, CREATE_CATEGORIES,
} from "@/lib/items/form";
import { ItemFields, type CatalogItem } from "@/lib/items/schema";

const items = (() => {
  const r = parseSeed(seed as SeedFile);
  if (!r.ok) throw new Error("seed");
  return r.payload.items;
})();
const fields = (it: CatalogItem) => ItemFields.parse(Object.fromEntries(Object.entries(it).filter(([k]) => !["id", "netIndex", "enabled"].includes(k))));

describe("item form <-> fields", () => {
  it("round-trips every seed item exactly", () => {
    for (const it of items) expect(ItemFields.parse(fromForm(toForm(fields(it))))).toEqual(fields(it));
  });

  it("maps empty optional numbers to null and keeps garbage as strings for zod to flag", () => {
    expect(num("")).toBeNull();
    expect(num(" 2.5 ")).toBe(2.5);
    expect(num("abc")).toBe("abc");
    const f = fromForm({ ...EMPTY_FORM, displayName: " Rope ", weightKg: "x", durabilityMax: "", hasContainer: true, maxWeightKg: "" }) as Record<string, unknown>;
    expect(f).toMatchObject({ displayName: "Rope", weightKg: "x", durabilityMax: null, container: { w: 2, h: 2, maxWeightKg: null } });
    const r = ItemFields.safeParse(f);
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path.join("."))).toContain("weightKg");
  });

  it("edits hydration through its own field, never as an effect row", () => {
    const jerky = toForm(fields(items.find((i) => i.id === "food_jerky")!));
    expect(jerky.hydration).toBe("-5");
    expect(jerky.effects.map((e) => e.type)).toEqual(["food"]);
    const effects = (hydration: string, extra = jerky.effects) => (fromForm({ ...jerky, hydration, effects: extra }) as { effects: unknown[] }).effects;
    const food = { type: "food", amount: 20 };
    expect(effects("10")).toEqual([food, { type: "water", amount: 10 }]);
    expect(effects("10", [...jerky.effects, { type: "water", amount: "40", levels: "", chance: "" }])).toEqual([food, { type: "water", amount: 10 }]);
    expect(effects("-5")).toEqual([food, { type: "water", amount: -5 }]);
    for (const h of ["", " ", "0", "0.0"]) expect(effects(h)).toEqual([food]);
    expect(effects("1x")).toEqual([food, { type: "water", amount: "1x" }]);
  });

  it("normalises CRLF in descriptions and copies slotBonus through", () => {
    const pack = items.find((i) => i.wearable && i.wearable.slotBonus > 0)!;
    const f = fromForm({ ...toForm(fields(pack)), description: "a\r\nb\rc" }) as { description: string; wearable: { slotBonus: number } };
    expect(f.description).toBe("a\nb\nc");
    expect(f.wearable.slotBonus).toBe(pack.wearable!.slotBonus);
  });
});

describe("errors in the form", () => {
  it("keys API issues by form path and joins duplicates", () => {
    expect(issuesByField([{ path: "fields.wearable.insulationC", message: "too big" }, { path: "id", message: "bad" }, { path: "fields", message: "x" }, { path: "id", message: "taken" }]))
      .toEqual({ "wearable.insulationC": "too big", id: "bad; taken", _form: "x" });
  });

  it("maps water effect issues onto the hydration input", () => {
    const sent = { effects: [{ type: "food", amount: 20 }, { type: "water", amount: 0 }] };
    expect(issuesByField([{ path: "fields.effects.1.amount", message: "not 0" }, { path: "fields.effects.0.amount", message: "big" }], sent)).toEqual({ hydration: "not 0", "effects.0.amount": "big" });
    expect(hydrationPath("fields.effects.1", sent)).toBe("hydration");
    expect(hydrationPath("fields.effects.0", sent)).toBeNull();
    expect(hydrationPath("fields.effects", sent)).toBeNull();
    expect(hydrationPath("fields.effects.1.amount", null)).toBeNull();
  });

  it("explains stale, locked, rate limits and publish refusals", () => {
    expect(errorMessage(409, { error: "stale" })).toMatch(/Someone saved/);
    expect(errorMessage(422, { error: "locked" })).toMatch(/read-only/);
    expect(errorMessage(429, { error: "rate_limited" })).toMatch(/Too many/);
    expect(errorMessage(422, { error: "invalid_catalog", errors: ["cloth_nvg: durabilityMax must stay 1000"] })).toMatch(/Saved nothing.*cloth_nvg/);
    expect(errorMessage(500, null)).toMatch(/Save failed/);
  });

  it("weapons edit only the inventory fields; new items cannot be weapons", () => {
    const w = editableFor({ id: "weapon_ak", category: "weapon" });
    expect(w.weapon).toBe(true);
    expect(["size.w", "weightKg", "stackMax", "durabilityMax", "ammoType"].every(w.can)).toBe(true);
    expect(["category", "displayName", "effects", "wearable"].some(w.can)).toBe(false);
    expect(editableFor({ id: "food_canned", category: "food" }).can("displayName")).toBe(true);
    expect(editableFor(null).weapon).toBe(false);
    expect(CREATE_CATEGORIES).not.toContain("weapon");
  });
});

describe("list filters", () => {
  const listed = items.map((i) => ({ ...i, pending: i.id === "food_jerky" }));
  it("parses and sanitises query params", () => {
    expect(parseFilters({ q: "  Pack ", category: "clothing", enabled: "disabled", pending: "1" })).toEqual({ q: "Pack", category: "clothing", enabled: "disabled", pending: true });
    expect(parseFilters({ category: "vehicle", enabled: "maybe", q: ["a", "b"] })).toEqual({ q: "a", category: "", enabled: "", pending: false });
  });
  it("filters by text (id or name), category, state and pending", () => {
    expect(filterItems(listed, parseFilters({ q: "backpack" })).every((i) => i.id.includes("backpack") || i.displayName.toLowerCase().includes("backpack"))).toBe(true);
    expect(filterItems(listed, parseFilters({ category: "weapon" }))).toHaveLength(8);
    expect(filterItems(listed, parseFilters({ enabled: "disabled" }))).toHaveLength(0);
    expect(filterItems(listed, parseFilters({ pending: "1" })).map((i) => i.id)).toEqual(["food_jerky"]);
    expect(filterItems(listed, parseFilters({}))).toHaveLength(67);
  });
});

describe("revision diff", () => {
  it("shows before/after per changed dotted path", () => {
    const a = items.find((i) => i.container)!;
    const b = { ...a, weightKg: 9, container: { ...a.container!, w: 1 } };
    expect(revisionDiff(a, b, ["container.w", "weightKg"])).toEqual([
      { path: "container.w", before: String(a.container!.w), after: "1" },
      { path: "weightKg", before: String(a.weightKg), after: "9" },
    ]);
    expect(revisionDiff(null, b, ["weightKg"])).toEqual([{ path: "weightKg", before: "—", after: "9" }]);
  });
});
