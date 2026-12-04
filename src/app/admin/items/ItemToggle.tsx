"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { buttonDanger, buttonSecondary } from "@/components/ui";
import { errorMessage } from "@/lib/items/form";

/** Disable/enable (a draft change like any other: servers see it after the next publish). */
export function ItemToggle({ id, enabled }: { id: string; enabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function toggle() {
    if (enabled && !confirm(`Disable ${id}? It stops spawning after the next publish; existing copies stay valid.`)) return;
    setBusy(true);
    setError("");
    const res = await fetch(`/api/admin/items/${encodeURIComponent(id)}/${enabled ? "disable" : "enable"}`, { method: "POST" }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(res ? errorMessage(res.status, await res.json().catch(() => null)) : "Network error.");
    router.refresh();
  }
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" className={enabled ? buttonDanger : buttonSecondary} disabled={busy} onClick={toggle}>{enabled ? "Disable" : "Enable"}</button>
      {error && <span role="alert" className="text-xs text-red-400">{error}</span>}
    </span>
  );
}
