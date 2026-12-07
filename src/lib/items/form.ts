/**
 * Pure helpers for the admin Items pages (client and server safe; no database). Form state keeps numbers as strings so
 * a half-typed value never throws; the API (zod) is the only validator and its issue paths map back onto form fields.
 */
import { BAKED_WEAPONS, CATEGORIES, type CatalogItem, type Category, type Effect, type ItemFields, WEAPON_EDITABLE } from "./schema";

export type EffectRow = { type: Effect["type"]; amount: string; levels: string; chance: string };
export type ItemForm = {
  displayName: string; description: string; category: Category; weightKg: string; stackMax: string; sizeW: string; sizeH: string;
  handsOnly: boolean; durabilityMax: string; ammoType: string; grantsMod: string; effects: EffectRow[]; hydration: string;
  hasWearable: boolean; slot: string; insulationC: string; waterproofing: string; wetnessAbsorption: string; carryBonusKg: string; slotBonus: number;
  hasContainer: boolean; containerW: string; containerH: string; maxWeightKg: string;
};

const s = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));

export const EMPTY_FORM: ItemForm = {
  displayName: "", description: "", category: "material", weightKg: "0.1", stackMax: "1", sizeW: "1", sizeH: "1", handsOnly: false,
  durabilityMax: "", ammoType: "", grantsMod: "", effects: [], hydration: "",
  hasWearable: false, slot: "body", insulationC: "0", waterproofing: "", wetnessAbsorption: "", carryBonusKg: "0", slotBonus: 0,
  hasContainer: false, containerW: "2", containerH: "2", maxWeightKg: "",
};

export function toForm(f: ItemFields): ItemForm {
  return {
    displayName: f.displayName, description: f.description, category: f.category, weightKg: s(f.weightKg), stackMax: s(f.stackMax),
    sizeW: s(f.size.w), sizeH: s(f.size.h), handsOnly: f.handsOnly, durabilityMax: s(f.durabilityMax), ammoType: f.ammoType ?? "", grantsMod: f.grantsMod ?? "",
    effects: f.effects.filter((e) => e.type !== "water").map((e) => (e.type === "stop_bleeding"
      ? { type: e.type, amount: "", levels: s(e.levels), chance: s(e.chance) }
      : { type: e.type, amount: s(e.amount), levels: "", chance: "" })),
    hydration: s(f.effects.find((e) => e.type === "water")?.amount),
    hasWearable: !!f.wearable, slot: f.wearable?.slot ?? "body", insulationC: s(f.wearable?.insulationC ?? 0), waterproofing: s(f.wearable?.waterproofing),
    wetnessAbsorption: s(f.wearable?.wetnessAbsorption), carryBonusKg: s(f.wearable?.carryBonusKg ?? 0), slotBonus: f.wearable?.slotBonus ?? 0,
    hasContainer: !!f.container, containerW: s(f.container?.w ?? 2), containerH: s(f.container?.h ?? 2), maxWeightKg: s(f.container?.maxWeightKg),
  };
}

/** "" -> null; a numeric string -> number; anything else stays a string so zod reports "expected number" on that path. */
export const num = (v: string): number | string | null => {
  const t = v.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
};
const req = (v: string) => num(v) ?? v; // required number: keep "" so zod says "expected number"
const str = (v: string) => (v.trim() === "" ? null : v.trim());

/** Form -> request `fields` (unvalidated). slotBonus is copied through unchanged (legacy, read-only). */
export function fromForm(f: ItemForm): unknown {
  return {
    displayName: f.displayName.trim(), description: f.description.replace(/\r\n?/g, "\n"), category: f.category,
    weightKg: req(f.weightKg), stackMax: req(f.stackMax), size: { w: req(f.sizeW), h: req(f.sizeH) }, handsOnly: f.handsOnly,
    durabilityMax: num(f.durabilityMax), ammoType: str(f.ammoType), grantsMod: str(f.grantsMod),
    effects: [
      ...f.effects.filter((e) => e.type !== "water").map((e) => (e.type === "stop_bleeding" ? { type: e.type, levels: req(e.levels), chance: req(e.chance) } : { type: e.type, amount: req(e.amount) })),
      ...(num(f.hydration) === null || num(f.hydration) === 0 ? [] : [{ type: "water", amount: req(f.hydration) }]),
    ],
    wearable: f.hasWearable
      ? { slot: f.slot, insulationC: req(f.insulationC), waterproofing: num(f.waterproofing), wetnessAbsorption: num(f.wetnessAbsorption), carryBonusKg: req(f.carryBonusKg), slotBonus: f.slotBonus }
      : null,
    container: f.hasContainer ? { w: req(f.containerW), h: req(f.containerH), maxWeightKg: num(f.maxWeightKg) } : null,
  };
}

export type Issue = { path: string; message: string };

/** API issues ("fields.wearable.insulationC", "id") -> { "wearable.insulationC": "..." } keyed by form path. */
export function issuesByField(issues: readonly Issue[] | undefined, fields?: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of issues ?? []) {
    const k = hydrationPath(i.path, fields) ?? (i.path.replace(/^fields\.?/, "") || "_form");
    out[k] = out[k] ? `${out[k]}; ${i.message}` : i.message;
  }
  return out;
}

/** "fields.effects.N(.amount)" -> "hydration" when effect N of the submitted `fields` is the water effect. */
export function hydrationPath(path: string, fields: unknown): string | null {
  const m = /^fields\.effects\.(\d+)(\.amount)?$/.exec(path);
  const effects = (fields as { effects?: { type?: string }[] } | null)?.effects;
  return m && effects?.[Number(m[1])]?.type === "water" ? "hydration" : null;
}

/** Human message for an API error body (never echoes the request). */
export function errorMessage(status: number, body: { error?: string; errors?: string[] } | null): string {
  switch (body?.error) {
    case "stale": return "Someone saved this item after you opened it. Review their version below, then re-apply your change.";
    case "conflict": return "An item with that id already exists.";
    case "locked": return "Some fields are read-only for this item (game rules); they are marked below.";
    case "invalid input": return "Some fields are invalid; they are marked below.";
    case "invalid_catalog": return `Saved nothing: the catalog would not pass the publish checks. ${(body.errors ?? []).slice(0, 5).join(" · ")}`;
    case "catalog_full": return "The catalog is full (netIndex 32766 reached).";
    case "rate_limited": return "Too many changes in a minute. Wait a moment and try again.";
    case "forbidden": return status === 403 ? "You are not allowed to do that (publishing is owner-only)." : "Forbidden.";
    case "not_found": return "This item no longer exists.";
    default: return "Save failed. Try again.";
  }
}

/** Which form fields are editable: weapons only WEAPON_EDITABLE; a baked weapon's (or any existing weapon's) category never. */
export function editableFor(item: { id: string; category: Category } | null) {
  const weapon = !!item && (item.category === "weapon" || (BAKED_WEAPONS as readonly string[]).includes(item.id));
  const allowed = new Set<string>(WEAPON_EDITABLE);
  return { weapon, can: (field: string) => !weapon || allowed.has(field.split(".")[0]) };
}

/** Categories offered when creating: never weapon (needs a baked WeaponDefinition). */
export const CREATE_CATEGORIES = CATEGORIES.filter((c) => c !== "weapon");

// ---- list filters ----

export type ItemFilters = { q: string; category: Category | ""; enabled: "" | "enabled" | "disabled"; pending: boolean };

export function parseFilters(sp: Record<string, string | string[] | undefined>): ItemFilters {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const cat = one(sp.category);
  const en = one(sp.enabled);
  return {
    q: one(sp.q).trim().slice(0, 64),
    category: (CATEGORIES as readonly string[]).includes(cat) ? (cat as Category) : "",
    enabled: en === "enabled" || en === "disabled" ? en : "",
    pending: one(sp.pending) === "1",
  };
}

type Listed = Pick<CatalogItem, "id" | "displayName" | "category" | "enabled"> & { pending?: boolean };
export function filterItems<T extends Listed>(items: readonly T[], f: ItemFilters): T[] {
  const q = f.q.toLowerCase();
  return items.filter((i) =>
    (!q || i.id.includes(q) || i.displayName.toLowerCase().includes(q))
    && (!f.category || i.category === f.category)
    && (!f.enabled || (f.enabled === "enabled") === i.enabled)
    && (!f.pending || !!i.pending));
}

// ---- revision diffs ----

export type DiffRow = { path: string; before: string; after: string };
const show = (v: unknown) => (v === undefined ? "—" : v === null ? "null" : typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v));
const at = (o: unknown, path: string) => path.split(".").reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Record<string, unknown>)[k] : undefined), o);

/** One row per changed dotted path, values shown as compact JSON ("—" = absent). */
export function revisionDiff(before: unknown, after: unknown, changed: readonly string[]): DiffRow[] {
  return changed.map((p) => ({ path: p, before: before == null ? "—" : show(at(before, p)), after: show(at(after, p)) }));
}
