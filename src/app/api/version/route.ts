import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type BuildId = { sha: string | null; builtAt: string | null };

async function readBuildId(): Promise<BuildId> {
  try {
    const raw = await readFile(join(process.cwd(), ".build-id.json"), "utf8");
    const parsed = JSON.parse(raw) as { sha?: string; builtAt?: string };
    const sha = typeof parsed.sha === "string" && parsed.sha && parsed.sha !== "unknown" ? parsed.sha : null;
    const builtAt = typeof parsed.builtAt === "string" && parsed.builtAt ? parsed.builtAt : null;
    return { sha, builtAt };
  } catch {
    return { sha: null, builtAt: null };
  }
}

/** Public, non-sensitive deploy identifier for post-deploy smoke checks. No secrets. */
export async function GET() {
  const body = await readBuildId();
  return NextResponse.json(body, {
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
    },
  });
}
