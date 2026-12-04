import { describe, expect, it } from "vitest";
import seed from "@/lib/items/seed.v1.json";
import { parseSeed, type SeedFile } from "@/lib/items/catalog";
import { catalogDiff, diffSummary } from "@/lib/items/diff";
import type { CatalogPayload } from "@/lib/items/schema";

const base = (() => {
  const r = parseSeed(seed as SeedFile);
  if (!r.ok) throw new Error("seed");
  return r.payload;
})();
const edit = (p: CatalogPayload, id: string, patch: Record<string, unknown>): CatalogPayload => ({ ...p, items: p.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) });

describe("catalog diff", () => {
  it("is empty for identical catalogs and lists everything as added when nothing is published", () => {
    const d = catalogDiff(base, structuredClone(base));
    expect(d.total).toBe(0);
    expect(diffSummary(d)).toBe("no changes");
    const first = catalogDiff(null, base);
    expect(first.added).toHaveLength(67);
    expect(first.settings).toEqual([]);
    expect(diffSummary(first)).toBe("67 added");
  });

  it("reports changed fields, enable/disable, additions, removals and settings", () => {
    let next = edit(base, "food_canned", { weightKg: 0.55, stackMax: 3 });
    next = edit(next, "food_jerky", { enabled: false });
    const extra = { ...base.items.find((i) => i.id === "food_canned")!, id: "food_rice_bag", netIndex: 67, displayName: "Rice" };
    next = { ...next, items: [...next.items, extra], settings: { ...next.settings, baseCarryKg: 30 } };
    const d = catalogDiff(base, next);
    expect(d.changed.map((c) => [c.id, c.fields])).toEqual([["food_canned", ["stackMax", "weightKg"]], ["food_jerky", ["enabled"]]]);
    expect(d.disabled).toEqual(["food_jerky"]);
    expect(d.added.map((a) => a.id)).toEqual(["food_rice_bag"]);
    expect(d.settings).toEqual(["baseCarryKg"]);
    expect(d.total).toBe(4);
    expect(diffSummary(d)).toBe("1 added, 2 changed (1 disabled), settings: baseCarryKg");
    const back = catalogDiff(next, base);
    expect(back.removed.map((r) => r.id)).toEqual(["food_rice_bag"]);
    expect(back.enabled).toEqual(["food_jerky"]);
    expect(diffSummary(back)).toBe("2 changed (1 enabled), 1 removed, settings: baseCarryKg");
  });

  it("compares nested fields by value, not key order", () => {
    const pack = base.items.find((i) => i.container)!;
    const reordered = edit(base, pack.id, { container: { maxWeightKg: pack.container!.maxWeightKg, h: pack.container!.h, w: pack.container!.w } });
    expect(catalogDiff(base, reordered).total).toBe(0);
    expect(catalogDiff(base, edit(base, pack.id, { container: { ...pack.container!, maxWeightKg: 20 } })).changed[0].fields).toEqual(["container.maxWeightKg"]);
  });
});
