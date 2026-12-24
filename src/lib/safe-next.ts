import { safeLauncherNext } from "@/lib/launcher/validate";

/** Player pages a signed-out user may be sent back to after login. */
export const SAFE_NEXT_PATHS: readonly string[] = ["/account", "/redeem", "/download"];

const MAX_LEN = 512;
const MAX_DECODES = 5;
// Backslash, scheme colon, C0/DEL/C1 controls, any (Unicode) whitespace. "@" is left to the allowlist.
const UNSAFE_CHAR = /[\\:\u0000-\u001F\u007F-\u009F\s]/;

const unsafe = (s: string) => !s.startsWith("/") || s.startsWith("//") || UNSAFE_CHAR.test(s);

/** An allowlisted same-origin path (query/fragment dropped), or null. Pure: usable on server and client. */
export function safeNextPath(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LEN) return null;
  let form = raw;
  for (let i = 0; ; i++) {
    if (unsafe(form)) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(form);
    } catch {
      return null; // malformed %
    }
    if (decoded === form) break;
    if (i === MAX_DECODES) return null; // still encoded after 5 decodes: refuse
    form = decoded;
  }
  const path = raw.split(/[?#]/, 1)[0];
  return SAFE_NEXT_PATHS.includes(path) ? path : null;
}

/** Where login may send the user: a launcher authorize path (verbatim) or an allowlisted player page. */
export function loginTarget(raw: unknown): string | null {
  return safeLauncherNext(raw) ?? safeNextPath(raw);
}
