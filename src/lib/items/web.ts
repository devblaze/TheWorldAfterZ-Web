import { json } from "@/lib/session";
import type { CatalogFail } from "./catalog";

const STATUS: Record<CatalogFail["error"], number> = {
  not_found: 404, conflict: 409, stale: 409, no_changes: 409, empty_catalog: 409, catalog_not_empty: 409, incompatible_schema: 409, invalid_catalog: 422,
};

/** JSON error for a failed catalog operation; validation details are field paths and ids only, never request bodies or secrets. */
export function catalogFailed(f: CatalogFail & Record<string, unknown>) {
  return json(Object.fromEntries(Object.entries(f).filter(([k]) => k !== "ok")), STATUS[f.error]);
}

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
