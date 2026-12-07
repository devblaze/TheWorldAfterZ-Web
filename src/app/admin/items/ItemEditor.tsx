"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { button, buttonSecondary, input, Notice } from "@/components/ui";
import {
  CREATE_CATEGORIES, editableFor, EMPTY_FORM, errorMessage, fromForm, issuesByField, toForm, type EffectRow, type ItemForm,
} from "@/lib/items/form";
import { CATEGORIES, CONSUMABLE_CATEGORIES, EFFECT_TYPES, EQUIP_SLOTS, ITEM_LIMITS, MODS, type CatalogItem } from "@/lib/items/schema";

type Props = {
  /** null = create. */
  item: (CatalogItem & { rev: number }) | null;
  owner: boolean;
  /** Optional fields no online server reports a capability for, labelled "not used in game yet". */
  unused: string[];
  notUsedLabel: string;
};

type Stale = { current: CatalogItem; rev: number };

export function ItemEditor({ item, owner, unused, notUsedLabel }: Props) {
  const router = useRouter();
  const create = item === null;
  const [id, setId] = useState("");
  const [form, setForm] = useState<ItemForm>(item ? toForm(item) : EMPTY_FORM);
  const [rev, setRev] = useState(item?.rev ?? 0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [stale, setStale] = useState<Stale | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const { weapon, can } = editableFor(item);

  const set = <K extends keyof ItemForm>(k: K, v: ItemForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    // Clear that field's error as soon as it is edited.
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([p]) => !p.startsWith(String(k)) && !fieldKeys(k, form.effects.length).some((x) => p === x || p.startsWith(`${x}.`)))));
  };
  const setEffect = (i: number, patch: Partial<EffectRow>) => {
    set("effects", form.effects.map((e, j) => (j === i ? { ...e, ...patch } : e)));
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([p]) => !p.startsWith("effects"))));
  };

  async function save(publish: boolean) {
    setBusy(true);
    setMessage(null);
    setErrors({});
    const fields = fromForm(form);
    const body = create
      ? { id: id.trim(), fields, ...(publish ? { publish: true, note: note || undefined } : {}) }
      : { expectedRev: rev, fields, ...(publish ? { publish: true, note: note || undefined } : {}) };
    const res = await fetch(create ? "/api/admin/items" : `/api/admin/items/${encodeURIComponent(item!.id)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(false);
    const data = res ? await res.json().catch(() => null) : null;
    if (!res || !res.ok) {
      setErrors(issuesByField(data?.issues, fields));
      if (data?.error === "stale") setStale({ current: data.current, rev: data.rev });
      setMessage({ kind: "error", text: res ? errorMessage(res.status, data) : "Network error. Nothing was saved." });
      return;
    }
    setStale(null);
    if (!create && data.changed?.length === 0 && !data.published) {
      setMessage({ kind: "info", text: publish ? "No changes to save or publish." : "No changes to save." });
      return;
    }
    // The page shows the result and remounts the editor at the new rev.
    const q = new URLSearchParams({ saved: String(data.rev), ...(data.published ? { published: String(data.published.version) } : {}) });
    router.replace(`/admin/items/${encodeURIComponent(data.item.id)}?${q}`);
    router.refresh();
  }

  /** Stale save: load their version (keeps nothing of ours) so the admin re-applies the change on top. */
  function loadTheirs() {
    if (!stale) return;
    setForm(toForm(stale.current));
    setRev(stale.rev);
    setStale(null);
    setErrors({});
    setMessage({ kind: "info", text: `Loaded rev ${stale.rev}. Re-apply your change and save again.` });
  }

  const err = (path: string) => errors[path] ? <span role="alert" className="block text-xs text-red-400">{errors[path]}</span> : null;
  const unusedTag = (path: string) => unused.includes(path) ? <span className="ml-1 rounded bg-stone-800 px-1 text-xs text-stone-400">{notUsedLabel}</span> : null;
  const lockTag = (field: string) => !can(field) ? <span className="ml-1 text-xs text-stone-500">(set in Unity)</span> : null;
  const text = (label: string, k: keyof ItemForm, path: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="text-sm">
      {label}{lockTag(path)}{unusedTag(path)}
      <input className={`${input} ${errors[path] ? "border-red-600" : ""}`} value={form[k] as string} disabled={!can(path)} aria-invalid={!!errors[path]}
        onChange={(e) => set(k, e.target.value as never)} {...extra} />
      {err(path)}
    </label>
  );

  return (
    <div className="space-y-4">
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      {errors._form && <Notice kind="error">{errors._form}</Notice>}
      {stale && (
        <div className="space-y-2 rounded border border-amber-800 p-3 text-sm">
          <p>Current saved version is rev {stale.rev} (you edited rev {rev}). Their values: <span className="font-mono text-xs">{stale.current.displayName} · {stale.current.weightKg} kg · stack {stale.current.stackMax}</span></p>
          <button type="button" className={buttonSecondary} onClick={loadTheirs}>Load rev {stale.rev} and discard my edits</button>
        </div>
      )}
      {weapon && <Notice>Weapon: only size, weight, stack, durability and ammo type are edited here; category and combat stats stay in Unity.</Notice>}

      <form onSubmit={(e) => { e.preventDefault(); void save(false); }} className="space-y-4" noValidate>
        <div className="grid gap-3 sm:grid-cols-2">
          {create ? (
            <label className="text-sm">
              Item id (permanent)
              <input className={`${input} font-mono ${errors.id ? "border-red-600" : ""}`} value={id} onChange={(e) => { setId(e.target.value); setErrors((e) => Object.fromEntries(Object.entries(e).filter(([p]) => p !== "id"))); }} required maxLength={ITEM_LIMITS.idMax} pattern="[a-z][a-z0-9_]+" placeholder="food_rice_bag" />
              {err("id")}
            </label>
          ) : (
            <div className="text-sm">Item id<div className="font-mono">{item!.id}</div><div className="text-xs text-stone-500">netIndex {item!.netIndex} · rev {rev} · {item!.enabled ? "enabled" : "disabled"}</div></div>
          )}
          {text("Display name", "displayName", "displayName", { maxLength: ITEM_LIMITS.displayNameMax, required: true })}
          <label className="text-sm sm:col-span-2">
            Description{lockTag("description")}
            <textarea className={`${input} ${errors.description ? "border-red-600" : ""}`} rows={3} maxLength={ITEM_LIMITS.descriptionMax} value={form.description} disabled={!can("description")} onChange={(e) => set("description", e.target.value)} />
            {err("description")}
          </label>
          <label className="text-sm">
            Category{!create && (weapon ? <span className="ml-1 text-xs text-stone-500">(locked)</span> : null)}
            <select className={input} value={form.category} disabled={weapon} onChange={(e) => set("category", e.target.value as ItemForm["category"])}>
              {(create ? CREATE_CATEGORIES : weapon ? CATEGORIES : CREATE_CATEGORIES).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            {err("category")}
          </label>
          {text("Weight (kg)", "weightKg", "weightKg", { inputMode: "decimal" })}
          {text(`Stack max (1..${ITEM_LIMITS.stackMax})`, "stackMax", "stackMax", { inputMode: "numeric" })}
          <div className="grid grid-cols-2 gap-2">
            {text("Grid width", "sizeW", "size.w", { inputMode: "numeric" })}
            {text("Grid height", "sizeH", "size.h", { inputMode: "numeric" })}
            {err("size")}
          </div>
          <label className="text-sm"><input type="checkbox" checked={form.handsOnly} disabled={!can("handsOnly")} onChange={(e) => set("handsOnly", e.target.checked)} /> Hands only (cannot be stored){lockTag("handsOnly")}{err("handsOnly")}</label>
          {text("Durability max (empty = none)", "durabilityMax", "durabilityMax", { inputMode: "numeric" })}
          {text("Ammo type (empty = none)", "ammoType", "ammoType", { maxLength: ITEM_LIMITS.ammoTypeMax })}
          <label className="text-sm">
            Grants mod (attachments){lockTag("grantsMod")}
            <select className={input} value={form.grantsMod} disabled={!can("grantsMod")} onChange={(e) => set("grantsMod", e.target.value)}>
              <option value="">none</option>
              {MODS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            {err("grantsMod")}
          </label>
        </div>

        <fieldset className="space-y-2 rounded border border-stone-800 p-3">
          <legend className="px-1 text-sm uppercase text-stone-400">Effects (food, water, medical){lockTag("effects")}</legend>
          {form.effects.map((e, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2">
              <select className={`${input} w-40`} value={e.type} disabled={!can("effects")} onChange={(ev) => setEffect(i, { type: ev.target.value as EffectRow["type"] })}>
                {EFFECT_TYPES.filter((t) => t !== "water").map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              {e.type === "stop_bleeding" ? (
                <>
                  <label className="text-sm">Levels<input className={`${input} w-24`} value={e.levels} disabled={!can("effects")} onChange={(ev) => setEffect(i, { levels: ev.target.value })} /></label>
                  <label className="text-sm">Chance 0..1<input className={`${input} w-24`} value={e.chance} disabled={!can("effects")} onChange={(ev) => setEffect(i, { chance: ev.target.value })} /></label>
                </>
              ) : (
                <label className="text-sm">Amount<input className={`${input} w-28`} value={e.amount} disabled={!can("effects")} onChange={(ev) => setEffect(i, { amount: ev.target.value })} /></label>
              )}
              <button type="button" className="text-sm underline" disabled={!can("effects")} onClick={() => set("effects", form.effects.filter((_, j) => j !== i))}>remove</button>
              {err(`effects.${i}`)}{err(`effects.${i}.amount`)}{err(`effects.${i}.levels`)}{err(`effects.${i}.chance`)}
            </div>
          ))}
          {can("effects") && <button type="button" className="text-sm underline" onClick={() => set("effects", [...form.effects, { type: "food", amount: "", levels: "", chance: "" }])}>add effect</button>}
          {err("effects")}
          {CONSUMABLE_CATEGORIES.includes(form.category) && (
            <label className="block text-sm">
              Hydration{lockTag("effects")}
              <input className={`${input} w-28 ${errors.hydration ? "border-red-600" : ""}`} inputMode="decimal" value={form.hydration} disabled={!can("effects")} aria-invalid={!!errors.hydration}
                onChange={(e) => set("hydration", e.target.value)} />
              <span className="block text-xs text-stone-500">Thirst points of the 100-point bar, per whole item. Sips and bites apply it pro rata. Positive hydrates; negative dries you out (jerky is -5). Leave empty for none. Range is -100 to 100, never exactly 0.</span>
              {err("hydration")}
            </label>
          )}
        </fieldset>

        <fieldset className="space-y-2 rounded border border-stone-800 p-3">
          <legend className="px-1 text-sm uppercase text-stone-400">
            <label><input type="checkbox" checked={form.hasWearable} disabled={!can("wearable")} onChange={(e) => set("hasWearable", e.target.checked)} /> Wearable</label>
          </legend>
          {form.hasWearable && (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="text-sm">Slot
                <select className={input} value={form.slot} disabled={!can("wearable")} onChange={(e) => set("slot", e.target.value)}>{EQUIP_SLOTS.map((s) => <option key={s} value={s}>{s}</option>)}</select>
                {err("wearable.slot")}
              </label>
              {text("Insulation (°C)", "insulationC", "wearable.insulationC", { inputMode: "decimal" })}
              {text("Carry bonus (kg)", "carryBonusKg", "wearable.carryBonusKg", { inputMode: "decimal" })}
              {text("Waterproofing 0..1 (empty = 0)", "waterproofing", "wearable.waterproofing", { inputMode: "decimal" })}
              {text("Wetness absorption ≥ 0 (ignored in v1)", "wetnessAbsorption", "wearable.wetnessAbsorption", { inputMode: "decimal" })}
              <div className="text-sm text-stone-500">Legacy slot bonus: {form.slotBonus} (read-only){err("wearable.slotBonus")}</div>
            </div>
          )}
          {err("wearable")}
        </fieldset>

        <fieldset className="space-y-2 rounded border border-stone-800 p-3">
          <legend className="px-1 text-sm uppercase text-stone-400">
            <label><input type="checkbox" checked={form.hasContainer} disabled={!can("container")} onChange={(e) => set("hasContainer", e.target.checked)} /> Container grid (backpack, pockets)</label>
          </legend>
          {form.hasContainer && (
            <div className="grid gap-3 sm:grid-cols-3">
              {text("Container width", "containerW", "container.w", { inputMode: "numeric" })}
              {text("Container height", "containerH", "container.h", { inputMode: "numeric" })}
              {text("Max weight kg (empty = unlimited)", "maxWeightKg", "container.maxWeightKg", { inputMode: "decimal" })}
            </div>
          )}
          {err("container")}
        </fieldset>

        <div className="flex flex-wrap items-end gap-3">
          <button type="submit" className={button} disabled={busy}>{create ? "Create draft" : "Save draft"}</button>
          {owner && (
            <>
              <label className="text-sm">Publish note<input className={`${input} w-64`} value={note} maxLength={ITEM_LIMITS.noteMax} onChange={(e) => setNote(e.target.value)} /></label>
              <button type="button" className={buttonSecondary} disabled={busy} onClick={() => void save(true)}>Save and publish</button>
            </>
          )}
        </div>
        {!owner && <p className="text-xs text-stone-500">Drafts go live when an owner publishes the catalog.</p>}
      </form>
    </div>
  );
}

/** Error paths a form key covers (sizeW -> size.w, insulationC -> wearable.insulationC, ...); fromForm appends water after the effect rows. */
function fieldKeys(k: keyof ItemForm, effectRows: number): string[] {
  const map: Partial<Record<keyof ItemForm, string[]>> = {
    sizeW: ["size.w", "size"], sizeH: ["size.h", "size"], slot: ["wearable.slot"], insulationC: ["wearable.insulationC"], waterproofing: ["wearable.waterproofing"],
    wetnessAbsorption: ["wearable.wetnessAbsorption"], carryBonusKg: ["wearable.carryBonusKg"], hasWearable: ["wearable", "container"], hasContainer: ["container"],
    containerW: ["container.w", "container"], containerH: ["container.h", "container"], maxWeightKg: ["container.maxWeightKg"], effects: ["effects"],
    hydration: ["hydration", `effects.${effectRows}.amount`, `effects.${effectRows}`],
  };
  return map[k] ?? [String(k)];
}
