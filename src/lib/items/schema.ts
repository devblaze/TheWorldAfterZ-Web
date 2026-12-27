import { z } from "zod";

/**
 * Item catalog contract v1 (docs/items/CONTRACT.md). Pure: shapes, limits and validation shared by the admin API,
 * the publish gate, the seed import and the server endpoint. Limits and game rules were confirmed by Unity Developer
 * against game main 3dfae383 (docs/items/CONTRACT.md section 11); keep them in this file.
 */
export const SCHEMA_VERSION = 1;

export const ITEM_LIMITS = {
  idMax: 48,
  displayNameMax: 48, // tooltip title wraps beyond this
  descriptionMax: 400,
  weightKgMax: 200,
  stackMax: 999, // hotbar count shows 3 digits (NetItemStack.Count is a short)
  sizeMax: 12,
  sizeWarnAbove: 8, // UI cells are tuned for at most 6x4
  containerMax: 10,
  durabilityMax: 32767, // NetItemStack.Durability is a short
  netIndexMax: 32766, // NetItemStack.Item is a short; -1 = empty
  ammoTypeMax: 16,
  insulationCMax: 30, // ClothingRules.MaxWarmth
  carryBonusKgMax: 1000,
  slotBonusMax: 64,
  effectAmountMax: 100,
  warmthEffectMax: 30,
  bleedLevelsMax: 3, // Bleeding.MaxLevel
  barePocketsMax: 6,
  baseCarryKgMin: 5,
  baseCarryKgMax: 200,
  maxClothingInsulationCMax: 60,
  batteryUnits: 1000, // FlashlightRules/NvgRules.BatteryUnits: torches and NVG must keep durabilityMax == 1000 in v1
  noteMax: 200,
  payloadBytesMax: 1024 * 1024,
} as const;

// Append-only, like the game enums. Lowercase strings on the wire.
export const CATEGORIES = ["weapon", "ammo", "food", "water", "medical", "material", "tool", "throwable", "clothing", "attachment"] as const;
export const EQUIP_SLOTS = ["head", "body", "legs", "feet", "back", "hands", "vest"] as const;
export const MODS = ["suppressor", "optic", "grip", "filter_red", "filter_green", "optic_scope", "grip_angled", "muzzle_brake", "weapon_light", "mag_extended"] as const;
export const EFFECT_TYPES = ["food", "water", "heal", "warmth", "stop_bleeding"] as const;
/** The game's Consumable set (ItemDefinition.Consumable): only these categories may carry effects. */
export const CONSUMABLE_CATEGORIES: readonly Category[] = ["food", "water", "medical"];

export type Category = (typeof CATEGORIES)[number];

/** The 9 baked WeaponDefinition items (netIndex 0..7 and 85, weapon_crowbar): category locked, only WEAPON_EDITABLE fields may change. */
export const BAKED_WEAPONS = ["weapon_pistol", "weapon_revolver", "weapon_shotgun_pump", "weapon_rifle_hunting", "weapon_ak", "weapon_knife", "weapon_bat", "weapon_axe", "weapon_crowbar"] as const;
/** Fields of a weapon the admin may change (combat tuning stays in Unity). */
export const WEAPON_EDITABLE = ["size", "weightKg", "stackMax", "durabilityMax", "ammoType"] as const;
/** Battery items whose drain uses the constant 1000 units; durabilityMax must stay 1000 until the game reads the definition. */
export const BATTERY_ITEMS = ["tool_flashlight_penlight", "tool_flashlight_standard", "tool_flashlight_tactical", "cloth_nvg"] as const;
/** Legacy flat-inventory values: shown read-only and copied through unchanged (removed in schemaVersion 2). */
export const READ_ONLY_FIELDS = ["wearable.slotBonus", "settings.baseSlots"] as const;

export const ITEM_ID = new RegExp(`^[a-z][a-z0-9_]{1,${ITEM_LIMITS.idMax - 1}}$`);
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;

const finite = (min: number, max: number) => z.number().finite().min(min).max(max);
const int = (min: number, max: number) => z.number().int().min(min).max(max);
/** Rounded to 3 decimals so float noise from forms never shows up as a change. */
const kg = (max: number) => finite(0, max).transform((v) => Math.round(v * 1000) / 1000);
const text = (min: number, max: number) => z.string().trim().min(min).max(max).regex(NO_CONTROL);
const amount = (max: number) => z.number().finite().gt(0).max(max);
/** Thirst points per whole item: negative dries you out (salty food); 0 is "no effect" and must be left out. */
const hydrationAmount = (max: number) => finite(-max, max).refine((v) => v !== 0, "must not be 0 (leave the effect out instead)");

export const Wearable = z.strictObject({
  slot: z.enum(EQUIP_SLOTS),
  insulationC: finite(0, ITEM_LIMITS.insulationCMax),
  waterproofing: finite(0, 1).nullable(), // new field, not used by the game yet
  wetnessAbsorption: finite(0, 1000).nullable(), // new field, not used by the game yet
  carryBonusKg: kg(ITEM_LIMITS.carryBonusKgMax),
  slotBonus: int(0, ITEM_LIMITS.slotBonusMax),
});

export const Container = z.strictObject({
  w: int(1, ITEM_LIMITS.containerMax),
  h: int(1, ITEM_LIMITS.containerMax),
  maxWeightKg: kg(ITEM_LIMITS.weightKgMax).nullable(), // new field: null = unlimited (today's game behaviour)
});

export const Effect = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("food"), amount: amount(ITEM_LIMITS.effectAmountMax) }),
  z.strictObject({ type: z.literal("water"), amount: hydrationAmount(ITEM_LIMITS.effectAmountMax) }),
  z.strictObject({ type: z.literal("heal"), amount: amount(ITEM_LIMITS.effectAmountMax) }),
  z.strictObject({ type: z.literal("warmth"), amount: amount(ITEM_LIMITS.warmthEffectMax) }),
  z.strictObject({ type: z.literal("stop_bleeding"), levels: int(1, ITEM_LIMITS.bleedLevelsMax), chance: z.number().finite().gt(0).max(1) }),
]);
export type Effect = z.infer<typeof Effect>;

/** Everything an admin may edit on an item (id, netIndex and enabled are managed separately). */
const fieldsShape = {
  displayName: text(1, ITEM_LIMITS.displayNameMax),
  // Line breaks (\n) allowed, no other control characters (keeps the canonical hash form identical in C#).
  description: z.string().max(ITEM_LIMITS.descriptionMax).regex(/^[^\u0000-\u0009\u000b-\u001f\u007f]*$/, "no control characters except line breaks"),
  category: z.enum(CATEGORIES),
  weightKg: kg(ITEM_LIMITS.weightKgMax),
  stackMax: int(1, ITEM_LIMITS.stackMax),
  size: z.strictObject({ w: int(1, ITEM_LIMITS.sizeMax), h: int(1, ITEM_LIMITS.sizeMax) }),
  handsOnly: z.boolean(),
  durabilityMax: int(1, ITEM_LIMITS.durabilityMax).nullable(),
  wearable: Wearable.nullable(),
  container: Container.nullable(),
  ammoType: text(1, ITEM_LIMITS.ammoTypeMax).nullable(),
  grantsMod: z.enum(MODS).nullable(),
  effects: z.array(Effect).max(EFFECT_TYPES.length),
};

type FieldsLike = {
  category: Category; stackMax: number; handsOnly: boolean; wearable: unknown; container: unknown; grantsMod: unknown; effects: { type: string }[];
};

/** Cross-field rules that make an item invalid (errors). Soft rules are in itemWarnings(). */
function crossField(v: FieldsLike, ctx: z.RefinementCtx) {
  const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  if (v.container && !v.wearable) issue("container", "a container needs wearable (worn grid)");
  if (v.grantsMod && v.category !== "attachment") issue("grantsMod", "only attachments grant a mod");
  if (v.effects.length && !CONSUMABLE_CATEGORIES.includes(v.category)) issue("effects", "only food, water and medical items have effects");
  if ((v.wearable || v.category === "clothing") && v.effects.some((e) => e.type === "warmth")) issue("effects", "clothing uses wearable.insulationC, not a warmth effect");
  if (new Set(v.effects.map((e) => e.type)).size !== v.effects.length) issue("effects", "at most one effect per type");
  if (v.handsOnly && v.stackMax !== 1) issue("stackMax", "hands-only items cannot stack");
}

// By type string (code point), as the game's seed orders them (med_saline_bag: heal before water).
const sortEffects = <T extends { effects: Effect[] }>(v: T): T => ({ ...v, effects: [...v.effects].sort((a, b) => codePointCompare(a.type, b.type)) });

export const ItemFields = z.strictObject(fieldsShape).superRefine(crossField).transform(sortEffects);
export type ItemFields = z.output<typeof ItemFields>;

/** One item exactly as it appears in the server payload. */
export const CatalogItem = z.strictObject({
  id: z.string().regex(ITEM_ID),
  netIndex: int(0, ITEM_LIMITS.netIndexMax),
  enabled: z.boolean(),
  ...fieldsShape,
}).superRefine(crossField).transform(sortEffects);
export type CatalogItem = z.output<typeof CatalogItem>;

export const CatalogSettings = z.strictObject({
  barePockets: z.strictObject({ w: int(1, ITEM_LIMITS.barePocketsMax), h: int(1, ITEM_LIMITS.barePocketsMax) }).nullable(),
  maxClothingInsulationC: finite(0, ITEM_LIMITS.maxClothingInsulationCMax).nullable(),
  baseCarryKg: finite(ITEM_LIMITS.baseCarryKgMin, ITEM_LIMITS.baseCarryKgMax).transform((v) => Math.round(v * 1000) / 1000).nullable(),
  baseSlots: int(0, 256).nullable(), // legacy, read-only in the admin
});
export type CatalogSettings = z.output<typeof CatalogSettings>;
export const EMPTY_SETTINGS: CatalogSettings = { barePockets: null, maxClothingInsulationC: null, baseCarryKg: null, baseSlots: null };

/** The stored and served snapshot (CatalogVersion.payload); version/hash/publishedAt come from the row. */
export type CatalogPayload = { schemaVersion: number; settings: CatalogSettings; items: CatalogItem[] };

export type CatalogCheck = { errors: string[]; warnings: string[] };

const fits = (s: { w: number; h: number }, g: { w: number; h: number }) => (s.w <= g.w && s.h <= g.h) || (s.h <= g.w && s.w <= g.h);

/** Soft rules: shown to the admin at publish, never block it. */
export function itemWarnings(item: CatalogItem, grids: { w: number; h: number }[]): string[] {
  const w: string[] = [];
  if (item.ammoType && item.category !== "weapon" && item.category !== "ammo") w.push(`${item.id}: ammoType on a ${item.category} item`);
  if (item.wearable && item.category !== "clothing") w.push(`${item.id}: wearable but category ${item.category}`);
  if (!item.handsOnly && item.enabled && grids.length && !grids.some((g) => fits(item.size, g))) w.push(`${item.id}: ${item.size.w}x${item.size.h} fits no enabled container grid`);
  if (item.size.w > ITEM_LIMITS.sizeWarnAbove || item.size.h > ITEM_LIMITS.sizeWarnAbove) w.push(`${item.id}: ${item.size.w}x${item.size.h} is larger than the inventory UI is tuned for (8)`);
  return w;
}

/**
 * Publish gate over the whole catalog. Errors block publishing: invalid items, duplicate ids, netIndex not exactly
 * 0..N-1, an id/netIndex pair changed or an item missing compared with `previous`, insulation above the settings cap,
 * payload too large.
 */
export function checkCatalog(payload: CatalogPayload, previous: CatalogPayload | null): CatalogCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ids = new Set<string>();
  payload.items.forEach((raw, i) => {
    const r = CatalogItem.safeParse(raw);
    if (!r.success) errors.push(`${raw?.id ?? `#${i}`}: ${r.error.issues.map((x) => `${x.path.join(".") || "item"} ${x.message}`).join("; ")}`);
    if (ids.has(raw.id)) errors.push(`${raw.id}: duplicate id`);
    ids.add(raw.id);
    if (raw.netIndex !== i) errors.push(`${raw.id}: netIndex ${raw.netIndex} at position ${i} (must be contiguous 0..N-1)`);
  });
  if (payload.items.length > ITEM_LIMITS.netIndexMax + 1) errors.push("too many items");
  const s = CatalogSettings.safeParse(payload.settings);
  if (!s.success) errors.push("settings: invalid");
  const cap = payload.settings?.maxClothingInsulationC;
  if (cap != null) for (const it of payload.items) if (it.wearable && it.wearable.insulationC > cap) errors.push(`${it.id}: insulationC above maxClothingInsulationC ${cap}`);
  if (previous) {
    const byId = new Map(payload.items.map((it) => [it.id, it]));
    for (const p of previous.items) {
      const now = byId.get(p.id);
      if (!now) errors.push(`${p.id}: removed (items can only be disabled)`);
      else if (now.netIndex !== p.netIndex) errors.push(`${p.id}: netIndex changed ${p.netIndex} -> ${now.netIndex}`);
    }
  }
  for (const it of payload.items) {
    if ((BATTERY_ITEMS as readonly string[]).includes(it.id) && it.durabilityMax !== ITEM_LIMITS.batteryUnits) errors.push(`${it.id}: durabilityMax must stay ${ITEM_LIMITS.batteryUnits} (battery units) in v1`);
    if ((BAKED_WEAPONS as readonly string[]).includes(it.id) !== (it.category === "weapon")) errors.push(`${it.id}: category weapon is reserved for the 9 baked weapons and cannot change`);
  }
  if (Buffer.byteLength(JSON.stringify(payload)) > ITEM_LIMITS.payloadBytesMax) errors.push("payload larger than 1 MiB");
  const grids = payload.items.filter((it) => it.enabled && it.container).map((it) => it.container!);
  for (const it of payload.items) warnings.push(...itemWarnings(it, grids));
  return { errors, warnings };
}

/** Dotted paths of the fields that differ (wearable.insulationC, effects, ...). */
export function changedFields(before: Record<string, unknown> | null, after: Record<string, unknown>): string[] {
  const out: string[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
    if (obj(a) && obj(b)) {
      for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) walk(a[k], b[k], path ? `${path}.${k}` : k);
    } else if (canonicalCatalogJson(a ?? null) !== canonicalCatalogJson(b ?? null)) out.push(path);
  };
  walk(before ?? {}, after, "");
  return out;
}

/**
 * Fields an admin may not change on an existing item (game rules from Unity Developer): a weapon's category and every
 * weapon field except WEAPON_EDITABLE; the legacy wearable.slotBonus. Returns dotted paths ("category", "wearable.slotBonus").
 */
export function lockedChanges(before: CatalogItem, after: ItemFields): string[] {
  const out: string[] = [];
  const changed = changedFields(before as unknown as Record<string, unknown>, { ...before, ...after } as unknown as Record<string, unknown>);
  if (before.category === "weapon" || after.category === "weapon") {
    out.push(...changed.filter((p) => !(WEAPON_EDITABLE as readonly string[]).some((f) => p === f || p.startsWith(`${f}.`))));
  }
  if (changed.includes("wearable.slotBonus") || (!!before.wearable !== !!after.wearable && (before.wearable?.slotBonus ?? 0) !== (after.wearable?.slotBonus ?? 0))) out.push("wearable.slotBonus");
  return [...new Set(out)];
}

/** Rules for a NEW item: no weapons (they need a baked WeaponDefinition), slotBonus 0 (legacy). */
export function createViolations(f: ItemFields): string[] {
  const out: string[] = [];
  if (f.category === "weapon") out.push("category");
  if (f.wearable && f.wearable.slotBonus !== 0) out.push("wearable.slotBonus");
  return out;
}

/**
 * Canonical JSON for the catalog `hash` (contract section 3.6), pinned so the game can recompute it in C#:
 * UTF-8; object keys sorted by Unicode code point; no whitespace; null values kept; `_`-prefixed keys dropped; arrays
 * in their given order (items sorted by netIndex, effects by type string in code point order); numbers in shortest round-trip form (ECMAScript
 * Number#toString, integers without ".0"); strings escaped as JSON.stringify does (the schema allows no control
 * characters except \n, so only \" \\ and \n escapes occur).
 */
export function canonicalCatalogJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalCatalogJson).join(",")}]`;
  if (v && typeof v === "object") {
    const keys = Object.keys(v).filter((k) => !k.startsWith("_")).sort(codePointCompare);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalCatalogJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  if (typeof v === "number" && !Number.isFinite(v)) throw new Error("non-finite number in catalog");
  return JSON.stringify(v ?? null);
}

function codePointCompare(a: string, b: string): number {
  const x = [...a].map((c) => c.codePointAt(0)!);
  const y = [...b].map((c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}
