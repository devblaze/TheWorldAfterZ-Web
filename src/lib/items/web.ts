import type { z } from "zod";
import { prisma } from "@/lib/db";
import { loadStanding } from "@/lib/moderation";
import { limitAdminItems } from "@/lib/rate-limit";
import { currentUser, json } from "@/lib/session";
import type { CatalogFail } from "./catalog";

const STATUS: Record<CatalogFail["error"], number> = {
  not_found: 404, conflict: 409, stale: 409, no_changes: 409, empty_catalog: 409, catalog_not_empty: 409, incompatible_schema: 409, catalog_full: 409, draft_changed: 409, version_changed: 409, invalid_catalog: 422, locked: 422,
};

/** JSON error for a failed catalog operation; validation details are field paths and ids only, never request bodies or secrets. */
export function catalogFailed(f: CatalogFail & Record<string, unknown>) {
  if (f.error === "locked") {
    // Same shape as invalidInput issues, so the form marks the field.
    const issues = (f.fields as string[]).map((p) => ({ path: p.startsWith("settings.") ? p : `fields.${p}`, message: "read-only for this item (game rule)" }));
    return json({ error: "locked", fields: f.fields, issues }, 422);
  }
  return json(Object.fromEntries(Object.entries(f).filter(([k]) => k !== "ok")), STATUS[f.error]);
}

/** 400 with one entry per zod issue (`path` dotted, e.g. "fields.wearable.insulationC"), so the form can mark the field. */
export const invalidInput = (error?: z.ZodError) =>
  json({ error: "invalid input", issues: (error?.issues ?? []).map((i) => ({ path: i.path.map(String).join("."), message: i.message })) }, 400);

/** Bounded JSON body (admin routes); null when missing, too large or not JSON. */
export async function adminJson(req: Request, max = 64 * 1024): Promise<unknown> {
  const text = await req.text().catch(() => null);
  if (text === null || text.length > max) return null;
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return null;
  }
}

export type ItemsActor = { user: { id: string }; owner: boolean };

/**
 * Shared gate of every admin item route: signed-in site admin (role ADMIN), else 403 `forbidden`; owner-only actions
 * (publish, rollback, seed, Save-and-publish) 403 for everyone else; then the per-user rate limit (429 `rate_limited` +
 * Retry-After). Runs before body validation, so invalid requests count too.
 */
export async function itemsGate(o: { ownerOnly?: boolean; publishing?: boolean } = {}): Promise<ItemsActor | Response> {
  const user = await currentUser();
  if (user?.role !== "ADMIN") return json({ error: "forbidden" }, 403);
  const owner = (await loadStanding(prisma, user)).level === "owner";
  if (o.ownerOnly && !owner) return json({ error: "forbidden" }, 403);
  const g = await limitAdminItems(user.id, !!o.publishing);
  if (!g.ok) return new Response(JSON.stringify({ error: "rate_limited" }), { status: 429, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": String(g.retryAfter) } });
  return { user: { id: user.id }, owner };
}

/** Thrown inside a transaction to roll it back and answer with this response (Save-and-publish with an invalid catalog). */
export class Rollback extends Error {
  constructor(public readonly response: Response) {
    super("rollback");
  }
}
