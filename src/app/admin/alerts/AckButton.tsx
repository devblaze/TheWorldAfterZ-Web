"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { buttonSecondary } from "@/components/ui";

export function AckButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function ack() {
    setBusy(true);
    setError("");
    const res = await fetch(`/api/admin/alerts/${encodeURIComponent(id)}/ack`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(res ? `Failed (${res.status}).` : "Network error.");
    router.refresh();
  }
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" className={buttonSecondary} disabled={busy} onClick={ack}>Acknowledge</button>
      {error && <span role="alert" className="text-xs text-red-400">{error}</span>}
    </span>
  );
}
