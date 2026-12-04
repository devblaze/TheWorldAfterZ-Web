// Usage: npm run items:seed -- [--file path/to/seed.json] [--check]
// Loads an item catalog seed (default: src/lib/items/seed.v1.json, generated from the game's ItemDefinition assets) into an
// EMPTY catalog and publishes it as the first version, audited as CATALOG_SEEDED with actor null (CLI).
// `_`-prefixed provenance keys (`_source`, `_comment`, ...) are dropped; the source repo/commit go into the audit meta.
// --check validates the file only and writes nothing. Production uses the owner-only POST /api/admin/items/seed instead
// (the runtime image has no tsx).
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { PrismaClient } from "@prisma/client";
import { importSeed, parseSeed, type SeedFile } from "../src/lib/items/catalog";

const { values } = parseArgs({ options: { file: { type: "string" }, check: { type: "boolean" } } });
const file = values.file ?? "src/lib/items/seed.v1.json";
const seed = JSON.parse(readFileSync(file, "utf8")) as SeedFile;

const parsed = parseSeed(seed);
if (!parsed.ok) {
  console.error(`Seed ${file} is invalid:\n- ${parsed.errors.join("\n- ")}`);
  process.exit(1);
}
console.log(`Seed ${file}: ${parsed.payload.items.length} items valid.`);
if (values.check) process.exit(0);

const prisma = new PrismaClient();
try {
  const r = await prisma.$transaction((tx) => importSeed(tx, { actorId: null, seed }), { timeout: 60_000 });
  if (!r.ok) {
    console.error(`Not imported: ${r.error}${"errors" in r && r.errors.length ? `\n- ${r.errors.join("\n- ")}` : ""}`);
    process.exitCode = 1;
  } else {
    console.log(`Imported ${r.itemCount} items as catalog version ${r.version} (hash ${r.hash.slice(0, 12)}).`);
  }
} finally {
  await prisma.$disconnect();
}
