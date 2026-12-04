"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { button, buttonDanger, input } from "@/components/ui";
import { errorMessage } from "@/lib/items/form";
import { ITEM_LIMITS } from "@/lib/items/schema";

async function post(url: string, body?: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => null);
  const data = res ? await res.json().catch(() => null) : null;
  return { res, data };
}

const catalogMessage = (status: number, data: { error?: string; errors?: string[] } | null) => {
  if (data?.error === "draft_changed") return "The draft changed since this preview (someone saved). Reload the page and review again.";
  if (data?.error === "version_changed") return "A new version was published since this page loaded. Reload and review again.";
  if (data?.error === "no_changes") return "Nothing to publish: the draft equals the live version.";
  if (data?.error === "catalog_not_empty") return "The catalog already has items; the seed only imports into an empty catalog.";
  if (data?.error === "invalid_catalog") return `Refused by the publish checks: ${(data.errors ?? []).slice(0, 5).join(" · ")}`;
  return errorMessage(status, data);
};

function Result({ error, ok }: { error: string; ok: string }) {
  if (error) return <p role="alert" className="text-sm text-red-400">{error}</p>;
  if (ok) return <p role="status" className="text-sm text-green-400">{ok}</p>;
  return null;
}

/** Owner only (the server enforces it too). Confirms the exact previewed draft via expectedDraftHash. */
export function PublishButton({ draftHash, summary, disabled }: { draftHash: string; summary: string; disabled: boolean }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  async function publish() {
    if (!confirm(`Publish the draft (${summary})? Every game server picks it up on its next heartbeat.`)) return;
    setBusy(true); setError(""); setOk("");
    const { res, data } = await post("/api/admin/items/publish", { expectedDraftHash: draftHash, ...(note.trim() ? { note: note.trim() } : {}) });
    setBusy(false);
    if (!res?.ok) return setError(res ? catalogMessage(res.status, data) : "Network error. Nothing was published.");
    setOk(`Published version ${data.version} (${data.itemCount} items).`);
    router.refresh();
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">Note (optional)<input className={`${input} w-72`} value={note} maxLength={ITEM_LIMITS.noteMax} onChange={(e) => setNote(e.target.value)} placeholder="what changed and why" /></label>
        <button type="button" className={button} disabled={busy || disabled} onClick={publish}>Publish</button>
      </div>
      <Result error={error} ok={ok} />
    </div>
  );
}

/** Owner only. Re-publishes `version` as a new version; confirms against the live version shown. */
export function RollbackButton({ version, latest, summary }: { version: number; latest: number; summary: string }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  async function rollback() {
    const typed = prompt(`Roll back to version ${version}? This publishes its content as a new version (${summary} against live v${latest}) and resets the draft to it. Type ${version} to confirm.`);
    if (typed?.trim() !== String(version)) return;
    const confirmVersion = Number(typed.trim());
    setBusy(true); setError(""); setOk("");
    const { res, data } = await post("/api/admin/items/rollback", { version, confirmVersion, expectedLatest: latest, ...(note.trim() ? { note: note.trim() } : {}) });
    setBusy(false);
    if (!res?.ok) return setError(res ? catalogMessage(res.status, data) : "Network error. Nothing changed.");
    setOk(`Rolled back: published version ${data.version} with the content of version ${data.restoredFrom}.`);
    router.refresh();
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">Note (optional)<input className={`${input} w-72`} value={note} maxLength={ITEM_LIMITS.noteMax} onChange={(e) => setNote(e.target.value)} /></label>
        <button type="button" className={buttonDanger} disabled={busy} onClick={rollback}>Roll back to v{version}</button>
      </div>
      <Result error={error} ok={ok} />
    </div>
  );
}

/** Owner only, empty catalog only: imports the committed game seed and publishes it as the first version. */
export function SeedButton({ itemCount }: { itemCount: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function seed() {
    const typed = prompt(`Import the game seed (${itemCount} items) and publish it as the first catalog version? Game servers switch from their baked items to it. Type SEED to confirm.`);
    if (typed?.trim() !== "SEED") return;
    setBusy(true); setError("");
    const { res, data } = await post("/api/admin/items/seed", { confirm: typed.trim() });
    setBusy(false);
    if (!res?.ok) return setError(res ? catalogMessage(res.status, data) : "Network error. Nothing was imported.");
    router.refresh();
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" className={button} disabled={busy} onClick={seed}>Import game seed</button>
      {error && <span role="alert" className="text-sm text-red-400">{error}</span>}
    </span>
  );
}
