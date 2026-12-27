# TWAZ item catalog: contract v1 (TWAZ-105 web, TWAZ-104 game)

Status: signed off by Lead for Nick on 2026-12-04 23:43 (Athens). Unity Developer confirmed it against game main 3dfae383
on 2026-12-04 (TWAZ-104, game PR #180 `docs/items/CONTRACT_ANSWERS.md`); the confirmed rules are in section 11 and are
applied from PR 2 on. Limits and game rules live in `src/lib/items/schema.ts`, capability names in `src/lib/items/capabilities.ts`.
Seed: `src/lib/items/seed.v1.json` (87 items). Implementation: PR 1 = models, validation, seed import, server endpoint,
heartbeat fields, owner-only publish/rollback API; PR 2 = draft edit UI and routes; PR 3 = versions/publish/rollback UI.

## 0. Decisions (Lead, 2026-12-04 23:43)
- Publish, Rollback and the seed import are **owner only** (verified + role ADMIN + `ADMIN_EMAILS` + `OWNER_EMAILS`, `ownerOrNull()`); other site admins edit drafts.
- **Draft + Publish**, with a Save-and-publish shortcut in the edit UI (PR 2; the publish half stays owner only).
- The game server **keeps its last good catalog** when a fetch fails (network, 401/403/429/5xx, 404 `no_catalog`) or the payload fails validation (unknown higher `schemaVersion`, invalid items). It never applies a partial catalog and never crashes; with no good catalog yet it uses the baked ScriptableObject defaults.
- Endpoint `GET /api/servers/{id}/items` with the heartbeat server-key auth, per-server rate limit and strong ETag.
- `wearable.waterproofing`, `wearable.wetnessAbsorption` and `container.maxWeightKg` are nullable new fields. The heartbeat carries an optional `capabilities` string array; `fieldSupport()`/`unusedFields()` label fields no server reports as "not used in game yet".

Sources read (read-only, API/sparse, no clones):
- Game repo `devblaze/TheWorldAfterZ` @ main `3dfae38` (see section 1).
- Web repo `devblaze/TheWorldAfterZ-Web` @ main (see section 2).

---------------------------------------------------------------------------------------------------

## 1. What the game has today (facts)

### 1.1 Definitions
- Class `TheWorldAfterZ.Items.ItemDefinition : ScriptableObject`
  `Assets/_Project/Scripts/Items/ItemDefinition.cs`. Weapons are `Combat.WeaponDefinition : ItemDefinition`
  (`Assets/_Project/Scripts/Combat/WeaponDefinition.cs`, adds about 50 combat/handling/audio fields).
- Assets: `Assets/_Project/Data/Items/Item_*.asset` and `Weapon_*.asset` (66 files) plus
  `Assets/_Project/Data/Weapon_Pistol.asset` (the pistol lives outside the Items folder).
- Database: `Assets/_Project/Data/Items/ItemDatabase.asset` (class `ItemDatabase`) holds an ordered list of 67 definitions.
  **The network sends the item as a `short` index into that list** (`NetItemStack.Item`, `ItemDatabase.ToNet/FromNet`);
  the code comment says "Append new items; don't reorder shipped ones". Saves and loot tables use the string `id`.
- Builder: `Assets/_Project/Editor/ItemsBuilder.cs` generates the assets (values are set there for new items).
- Items by category (seed): clothing 22, tool 13, attachment 10, weapon 9, material 8, medical 7, ammo 5, food 5, water 5, throwable 3.

### 1.2 Field map (ItemDefinition field -> what uses it -> proposed contract field)
| Game field | Meaning / use | Contract field |
|---|---|---|
| `id` (string, snake_case, "never rename once shipped") | saves, loot, code | `id` |
| (list index in ItemDatabase) | network id (short) | `netIndex` |
| `displayName`, `description` | UI/tooltip | `displayName`, `description` |
| `category` enum Weapon, Ammo, Food, Water, Medical, Material, Tool, Throwable, Clothing, Attachment (append-only ints) | tooltip, `Consumable` = Food/Water/Medical | `category` (lowercase string) |
| `maxStack` (min 1) | stacking | `stackMax` |
| `weight` (kg per unit) | carry load (`ItemStack.Weight = weight*count`, `InventoryRules` speed penalty) | `weightKg` |
| `sizeW`, `sizeH` (0 treated as 1) | DayZ-style grid footprint, rotatable (`ItemSizeRules`) | `size{w,h}` |
| `handsOnly` | cannot go in any grid; carried in hands | `handsOnly` |
| `maxDurability` (0 = none) | `ItemStack.Durability` (short) = uses left; also used as battery units by flashlights/NVG (1000) | `durabilityMax` (null = none) |
| `hunger`, `thirst`, `health` | `Consumable.Food/Water/Health` (heal is shown in words only, never as a number) | `effects[food|water|heal]` |
| `warmth` | **dual use**: consumable = degrees C of body warmth restored; wearable (`equipSlot != None`) = insulation in degrees C while worn, summed over the paper doll and capped at `ClothingRules.MaxWarmth` = 30 | wearable: `wearable.insulationC`; consumable: `effects[warmth]` |
| `stopsBleeding` (levels), `stopBleedingChance` (0..1) | `Consumable.StopBleedLevels/Chance` (bandage 1 at 100%, rag 1 at 50%) | `effects[stop_bleeding]` |
| `equipSlot` enum None, Head, Body, Legs, Feet, Back, Hands, Vest | paper doll | `wearable.slot` |
| `carryBonus` (kg), `slotBonus` | extra carry weight / unlocked main slots while worn (`InventoryComponent.RecomputeLimits`) | `wearable.carryBonusKg`, `wearable.slotBonus` |
| `containerW`, `containerH` (0 = none, then derived from `slotBonus`: w=min(6,n), h=ceil(n/w)) | worn clothing/backpack grid (`ItemSizeRules.ClothingGridSize`) | `container{w,h}` (explicit; null if none) |
| `ammoType` | calibre string (ammo items and guns) | `ammoType` |
| `grantsMod` (flags Suppressor 1, Optic 2, Grip 4, FilterRed 8, FilterGreen 16, plus five more from game d19e76b92: optic_scope, grip_angled, muzzle_brake, weapon_light, mag_extended) | attachment | `grantsMod` |
| `icon`, `iconColor`, `shortLabel`, `worldModel`, `spawnPrefab`, `wornPart` | art / presentation / prefabs | **not in the catalog** (Unity-owned, keyed by `id`) |

### 1.3 Other numbers the game keeps outside item assets
- Bare pockets grid 2x2 (`InventoryComponent.Storage.cs` consts `BarePocketColumns/Rows`); pockets exist only while no top or pants is worn.
- `MaxWarmth` 30 (const). `baseCarryWeight` (code default 25 kg) and `baseSlots` (code default 18): `[SerializeField]` on `InventoryComponent`, so the player prefab may override them (not verified).
- World storage (crates, cupboards, trunks, death bags): `LootContainer` `slots` (default 12, a flat slot count, not a grid) and the `LootEntry` loot table are serialized on scene/prefab objects, not in item assets. Out of scope for v1 (loot tables untouched, as in TWAZ-104).
- Weapon combat tuning (damage, range, spread, recoil, audio cues, grip poses): stays in Unity assets for v1.

### 1.4 Fields the game LACKS (Nick asked for them)
- **Wetness / waterproofing per item: does not exist.** The player has `SurvivalStats.Wetness` (0..1), `WetChill` 8 C, `RainSoak`, `PrecipitationSoak`, `WetPerSecond`, `DryPerSecond` (Survival/SurvivalStats.cs), but no `ItemDefinition` field and no clothing rule feeds them. The HUD already has a "wet" status icon. So `wearable.waterproofing` and `wearable.wetnessAbsorption` are new, null for every item, and need new game logic.
- **Insulation as its own field: not present.** It is the overloaded `warmth` (see 1.2). The contract splits it. Seed rule: wearable -> `insulationC`, non-wearable -> `effects[warmth]` (no current non-wearable item has warmth > 0).
- **Per-container weight capacity: not present.** Grids are created with infinite max weight (`new ItemGrid(w, h, float.PositiveInfinity)`); the only caps are grid cells and the wearer's `carryBonus`. Contract has `container.maxWeightKg` (null = unlimited), null for all.
- **Item condition / wear rate:** only `maxDurability` (uses/battery units). No degradation rate, no repair.
- Not in the game, so not in v1: food spoilage, rarity/value, item tags, crafting recipes.

---------------------------------------------------------------------------------------------------

## 2. What the web repo has today (how this fits)

- **Server auth**: header `Authorization: TwazServer <serverId>.<secret>` (`src/lib/servers.ts parseServerAuth`, secret sha256-compared to `OfficialServer.secretHash`, server must be ACTIVE). Reused unchanged. Never cookies.
- **Server GET shell**: `serverGet()` in `src/lib/server-api.ts`: credential -> path `{id}` must equal the authenticated server (else 403) -> per-server rate limit (`SERVER_LIMITS`, the 304 counts too) -> one REPEATABLE READ transaction -> strong ETag via `etagFor(body)` (sha256 of canonical JSON) and `If-None-Match` -> 304. Used by `/api/servers/{id}/admin-roster`, `/bans`, `/commands`. `src/proxy.ts` already treats every `/api/servers/*` path as CSRF-exempt and no-store.
- **Heartbeat** `POST /api/servers/heartbeat` returns `{ ok, checkedAt, maxPlayers, rosterVersion, bansVersion, commandsVersion }`. Versions are integers in `ModerationCounter` (`bump()` in the same transaction as the change). Recommended game cadence (docs/MODERATION.md): heartbeat every 10 s, then fetch only the resource whose version changed, plus a full refresh every 60 s with `If-None-Match`. The heartbeat zod schema is a non-strict `z.object`, so an extra optional field from the game is accepted by old and new servers.
- **Commands/ack channel** (`ServerCommand`, `/api/servers/{id}/commands`, `.../ack`): only `kick` today. The model has a required `userId` (target account), `pendingCommands()` hard-codes `type: "kick"` and `accountId`, TTL 5 min.
- **Audit**: one generic `AuditLog { id, actorId?, action, targetId?, meta Json?, at }` (`@@index([at])`), written in the same transaction as the change; `meta` holds ids/old/new, never emails/secrets. Per-domain action constants (`SERVER_AUDIT`, `MODERATION_AUDIT`). Example of old/new audit: `setServerCapacity()` in `src/lib/server-admin.ts`.
- **Admin**: pages under `src/app/admin/*` guarded by `requireAdminPage()`; JSON/form routes under `src/app/api/admin/*` guarded by `adminOrNull()` (User.role = ADMIN, verified email; owner/game-admin tiers are separate, see docs/MODERATION.md); one POST route per action returning JSON or `seeOther` 303; `export const dynamic = "force-dynamic"; runtime = "nodejs"`; row locks (`FOR UPDATE`) in the mutation transaction; zod strict objects; Athens time display helper.
- Prisma: Postgres, migrations in `prisma/migrations/<timestamp>_<name>/migration.sql`, cuid ids. Next.js here is a newer major with breaking changes (AGENTS.md says to read `node_modules/next/dist/docs/` before writing code).

---------------------------------------------------------------------------------------------------

## 3. Proposed API

### 3.1 Endpoint
`GET /api/servers/{serverId}/items` (deviation from the brief's `/api/server/items`: it must live under `/api/servers/{id}/` to reuse `serverGet`, the path-id check, the rate-limit buckets and the existing proxy/no-store/CSRF-exempt rules; the id is the server's own id, the same one in `TWAZ_SERVER_ID`).

- Auth: `Authorization: TwazServer <id>.<secret>`. 401 `{"error":"invalid_server"}`, 403 `{"error":"forbidden"}` (path id is not you), 429 `{"error":"rate_limited"}` + `Retry-After`. Limit: new `SERVER_LIMITS.items` = 30 per server per 60 s (a 304 counts).
- Never reachable from a launcher/client credential, no cookies, no CORS, `Cache-Control: no-store`. The game client never calls the website for items; the server forwards what clients need over game netcode (see Q1).
- `If-None-Match` with the strong ETag gives 304 and no body.
- 200 body (serves the latest PUBLISHED catalog snapshot, never the admin's unpublished draft). 404 `{"error":"no_catalog"}` before the first publish (the game then keeps its baked ScriptableObject defaults).
- Methods other than GET: 405.

```jsonc
{
  "schemaVersion": 1,          // integer. Bumped only on breaking shape changes. Unknown higher value: the game must refuse the payload and keep its current catalog.
  "version": 7,                // integer, published catalog version, strictly increasing (also rollback = new higher version). Equals heartbeat itemsVersion.
  "hash": "9f2c...64 hex",     // sha256 hex of the canonical JSON of {schemaVersion, settings, items}, pinned in 3.6. The game recomputes it and rejects a mismatch. The HTTP ETag is a separate strong ETag of the whole body.
  "publishedAt": "2026-12-04T21:40:00.000Z",   // ISO UTC
  "settings": {                // optional block, see 3.4
    "barePockets": { "w": 2, "h": 2 },
    "maxClothingInsulationC": 30,
    "baseCarryKg": 25,
    "baseSlots": 18
  },
  "items": [ /* sorted by netIndex ascending, disabled items INCLUDED */ ]
}
```

### 3.2 Item object
```jsonc
{
  "id": "cloth_backpack_large",        // string ^[a-z][a-z0-9_]{1,47}$, immutable, unique
  "netIndex": 31,                      // integer 0..32766, immutable, unique, append-only (see 3.5)
  "enabled": true,                     // false = "disabled": id and netIndex stay resolvable; see Q9 for what the game does
  "displayName": "Hiking Backpack",    // string 1..48 (tooltip title wraps beyond that)
  "description": "",                   // string 0..400, "" allowed (never null); line breaks (\n) allowed, no other control characters
  "category": "clothing",              // weapon|ammo|food|water|medical|material|tool|throwable|clothing|attachment; weapon = the 9 baked weapons only (11)
  "weightKg": 1.5,                     // number 0..200, max 3 decimals, per unit
  "stackMax": 1,                       // integer 1..999 (hotbar shows 3 digits)
  "size": { "w": 4, "h": 3 },          // integer 1..12 each; inventory footprint; publish warns above 8 (UI tuned for 6x4)
  "handsOnly": false,
  "durabilityMax": null,               // integer 1..32767 | null (null = no durability); 1000 for torches and NVG in v1 (11)
  "wearable": {                        // object | null (null = not wearable)
    "slot": "back",                    // head|body|legs|feet|back|hands|vest
    "insulationC": 0,                  // number 0..30, degrees C of cold resistance while worn
    "waterproofing": null,             // number 0..1 | null (null = 0). Scales weather soak only (11)
    "wetnessAbsorption": null,         // number >= 0 | null. Reserved: accepted, ignored by the game in v1
    "carryBonusKg": 25,                // number 0..1000
    "slotBonus": 12                    // integer 0..64. Legacy (flat Main inventory): read-only, copied through, 0 for new items; removed in schemaVersion 2
  },
  "container": { "w": 4, "h": 3, "maxWeightKg": null },  // object | null. Worn grid (backpack/shirt/pants). w,h integer 1..10. maxWeightKg number | null (null = unlimited, today's behaviour). Requires wearable != null.
  "ammoType": null,                    // string 1..16 | null (calibre, e.g. "9mm", ".357")
  "grantsMod": null,                   // suppressor|optic|grip|filter_red|filter_green|optic_scope|grip_angled|muzzle_brake|weapon_light|mag_extended | null. Requires category "attachment".
  "effects": []                        // typed list, see 3.3
}
```
Nullable rules: every key is always present (no omitted keys); `null` means "game has no value / feature off", never "unknown, guess". Strings are never null except `ammoType`. Objects (`wearable`, `container`) are null or complete. Numbers are JSON numbers (no strings, no NaN/Infinity).

### 3.3 Effects (typed list, discriminated by `type`, at most one entry per type, order irrelevant and sorted by the `type` string in code point order)
```jsonc
{ "type": "food",  "amount": 35 }                       // hunger points restored, 0 < amount <= 100
{ "type": "water", "amount": 40 }                       // hydration: thirst points (also cools), -100 <= amount <= 100, never 0 (see below)
{ "type": "heal",  "amount": 15 }                       // HP healed, 0 < amount <= 100 (UI shows words, never the number)
{ "type": "warmth", "amount": 5 }                       // degrees C restored when cold, 0 < amount <= 30 (consumables only, never clothing)
{ "type": "stop_bleeding", "levels": 1, "chance": 0.5 } // integer levels 1..3 (Bleeding.MaxLevel), chance 0 < chance <= 1 (server RNG; used up either way)
```
Hydration (TWAZ-112, game PR #183) is the `water` entry, not a separate field: thirst points of the 100-point bar per whole item; sips and bites apply it pro rata. Positive hydrates, negative dries you out (salty food: jerky is -5). Any consumable (`food`, `water`, `medical`) may carry it, next to `food` on the same item; a value of 0 or empty means "no effect" and the entry is left out. `food` and `heal` stay strictly positive. Seed defaults (water items unchanged at 40/60/100): canned beans `food_canned` +10, canned stew `food_canned_large` +15, raw meat `food_meat_raw` +4, jerky `food_jerky` -5.

The game ignores an unknown effect `type` (drops that effect, logs once), so new types need no `schemaVersion` bump.

### 3.4 `settings`
- `barePockets` `{w,h}` 1..6 each (2x2 today), editable.
- `maxClothingInsulationC` 0..60 (30 today, `ClothingRules.MaxWarmth`), editable; caps the worn total.
- `baseCarryKg` 5..200 (25, `Player.prefab:9188-9189`), editable. Real carry = `baseCarryKg` + sum of worn `carryBonusKg`.
- `baseSlots` (18): legacy flat inventory, read-only (a settings save that changes it is refused 422 `locked`).

### 3.5 Identity rules
- `id` and `netIndex` are assigned at create and never change, never reused, never deleted. "Delete" does not exist, only `enabled: false`.
- The website allocates `netIndex = max(netIndex) + 1` inside the create transaction (unique constraint). The seed carries the current ItemDatabase list index.
- `netIndex` is a `short` on the wire, so max 32766 (-1 is the empty marker in `NetItemStack.Empty`); create answers 409 `catalog_full` past that. Contiguous 0..N-1, append-only (rows are never deleted).

### 3.6 Canonical hash (pinned; the game recomputes it)
`hash = sha256_hex(UTF-8 bytes of canonical({schemaVersion, settings, items}))`, `version` and `publishedAt` excluded (a rollback re-publishes the same content with the same hash). Canonical form:
- object keys sorted by Unicode code point; no whitespace; `null` values kept; `_`-prefixed keys dropped;
- arrays keep their order: `items` sorted by `netIndex`, each item's `effects` sorted by the `type` string in code point order (the stored form; `heal` before `water`, as the game's seed has `med_saline_bag`);
- numbers in shortest round-trip form (ECMAScript `Number#toString`, as `JSON.stringify`): integers without `.0` (`25`, not `25.0`), `0.4`, `1.25`;
- strings as `JSON.stringify` writes them: `"` and `\` escaped, `\n` for a line break, everything else (including non-ASCII) as raw UTF-8. The schema allows no other control characters, so no other escapes occur.

Test vectors (both in `tests/items-rules.test.ts`):
1. Two items (food with escaped quotes, a line break and non-ASCII; a disabled jacket with nulls): canonical string in the test, `hash = 60afdd493d07abd3c649cbc19efc47eabff1596003555c96be6b2da8d6521a9e`.
2. The committed seed (87 items, settings 2x2 / 30 / 25 / 18): `hash = 062356206817d4b8e924a4e15898dd2ae9505a94e2f4639ec97650204355f9cb`, the same value the game's seed carries at main `d19e76b92` (Gitea game PR #7: 19 items appended at `netIndex` 68..86, five new `grantsMod` values, `weapon_crowbar`; before that `d88460bd67fcb1aea4c801b01c0469af9817566657798467abe6e1dd7953253a` (68 items) at game commit `14685039`, Gitea game PR #7, branch `feature/data-driven-items`: `cloth_vest_tactical`, slot `vest`; before that `ee71e95122372e488abc8b8658894d22f06a49c5201a3a2dab4ea56aee7f145f` at game commit `51e23691`, TWAZ-112, game PR #183: the four hydration defaults in 3.3; before that `ed39051e...`, game PR #180). The integration test checks the served `hash` after a seed import equals it.

---------------------------------------------------------------------------------------------------

## 4. Reload mechanism

**Recommendation: heartbeat version piggyback + ETag pull; no new command type.** It is the pattern the game already runs for roster/bans/commands.
1. Start-up: after the first successful heartbeat (or before it, the endpoint is independent), the server calls `GET /api/servers/{id}/items`, validates (schemaVersion, per-item rules in section 5), applies, caches the last good payload to disk, and remembers `version` and ETag. If 404/401/5xx/invalid: use the cached payload, else baked ScriptableObject defaults, and retry with backoff (honor `Retry-After`). Never crash the server.
2. Runtime: heartbeat 200 gains one integer, `itemsVersion` (latest published version, 0 = none). When it differs from the loaded `version`, the server immediately re-pulls with `If-None-Match`. Plus a full refresh every 60 s with `If-None-Match` as a safety net (same cadence as the other three resources). Admin clicks Publish -> every server has it within one heartbeat (the game heartbeats every 30 s).
3. Ack for the admin UI: the server adds an optional `items_version` (int, the `version` it has loaded) to the heartbeat body. The website stores `OfficialServer.itemsVersionApplied` and the Items page shows "server X on v7 / behind (v6)". This replaces the command-ack for visibility.
4. Capabilities: the server adds an optional `capabilities` array (each `^[a-z0-9][a-z0-9_.:-]{0,63}$`, max 64) to the heartbeat body; stored sorted and unique in `OfficialServer.capabilities`. Names (confirmed by Unity): `items.v1` (loads catalog schema 1, sent first), `items.waterproofing`, `items.wetness_absorption`, `items.container_max_weight` (each sent only once the game applies that field). The admin labels a field "not used in game yet" unless an online server (ACTIVE, heartbeat within 90 s) reports its capability.
5. For both heartbeat fields: absent = stored value unchanged; absent after a restart (new `instance_nonce`) = reset (`itemsVersionApplied` null, `capabilities` empty), the same rule as `playerAccountIds`. Heartbeat 200 adds `itemsVersion` (latest published version, 0 before the first publish).
6. Last good catalog: see section 0. The website never sends a partial catalog: every 200 is one complete immutable published version.

Why not the command channel: `ServerCommand` is built for per-player, 5-minute-TTL kicks (required `userId`, hard-coded `type: "kick"`, `accountId` in the response). A `reload_items` command would need a migration (nullable `userId`), a changed `pendingCommands` mapping and per-server fan-out on every publish, while a missed or expired command (server offline > 5 min) means the server never reloads. A version number is stateless and self-healing: a server that was offline just sees a different `itemsVersion` on its first heartbeat. If Nick wants an explicit "reload now" button anyway, it can be added later as a `reload_items` command that only makes the server do the same `If-None-Match` pull (idempotent), with the migration cost above.

"Reload endpoint" from Nick's brief is therefore: the same `GET .../items` (conditional) triggered by the version change. There is no separate server-side reload route on the website. (Unity: if the game server needs a local reload trigger such as a console command or admin power, that is on your side.)

---------------------------------------------------------------------------------------------------

## 5. Validation rules (zod strict objects server-side; the same rules re-checked at publish; nothing client-side is trusted)

Per item:
- `id` regex above, immutable after create; `netIndex` server-assigned, never accepted from the form after create.
- `displayName` 1..48 trimmed, no control characters; `description` 0..400, no control characters except `\n`.
- Numeric ranges as in 3.2; all finite; `weightKg` rounded to 3 decimals; ints are ints.
- `container` requires `wearable`; `grantsMod` requires category `attachment`; `ammoType` only for categories `weapon`/`ammo` (warn otherwise); non-empty `effects` only for categories `food`/`water`/`medical` (the game's `Consumable` set); `effects[warmth]` not allowed on a wearable or clothing.
- Edit locks (422 `locked`, with `issues` on the fields): a weapon's category and every weapon field except size, weightKg, stackMax, durabilityMax, ammoType; `wearable.slotBonus` on any item. Create refuses category `weapon` and a non-zero `slotBonus`.
- `wearable.slot` set only for category `clothing` or an item the game already equips (warn).
- `handsOnly` implies `stackMax = 1`.
- `size` must fit at least one enabled container grid unless `handsOnly` (rotation allowed), checked at publish as a warning.
Catalog (publish gate, any error blocks publish):
- unique `id`, unique `netIndex`, `netIndex` set is contiguous 0..N-1 (matches the game's list), `N <= 32767`.
- no existing `id`/`netIndex` pair changed since the previous published version; no item removed.
- every wearable `insulationC` <= `settings.maxClothingInsulationC`.
- category `weapon` exactly for the 9 baked weapons (`weapon_pistol`, `weapon_revolver`, `weapon_shotgun_pump`, `weapon_rifle_hunting`, `weapon_ak`, `weapon_knife`, `weapon_bat`, `weapon_axe` at `netIndex` 0..7, and `weapon_crowbar` at 85). Admins cannot create weapons.
- `durabilityMax == 1000` for `tool_flashlight_penlight`, `tool_flashlight_standard`, `tool_flashlight_tactical` and `cloth_nvg` (battery drain uses the constant 1000 units until the game reads the definition).
- payload <= 1 MiB.
Concurrency: edit forms carry `expectedRev`; a stale save gets 409 with the current values (optimistic lock, plus `FOR UPDATE` on the item row in the transaction).

---------------------------------------------------------------------------------------------------

## 6. Prisma model sketch

```prisma
// Working (draft) definition. One row per item, never deleted.
model Item {
  id             String    @id            // game id, immutable
  netIndex       Int       @unique        // immutable, append-only, allocated max+1 in the create transaction
  enabled        Boolean   @default(true)
  displayName    String
  description    String    @default("")
  category       String                   // validated by zod enum (not a Prisma enum: the game appends categories; avoids a migration each time)
  weightKg       Float
  stackMax       Int       @default(1)
  sizeW          Int       @default(1)
  sizeH          Int       @default(1)
  handsOnly      Boolean   @default(false)
  durabilityMax  Int?
  ammoType       String?
  grantsMod      String?
  wearable       Json?                    // { slot, insulationC, waterproofing, wetnessAbsorption, carryBonusKg, slotBonus }
  container      Json?                    // { w, h, maxWeightKg }
  effects        Json      @default("[]") // [{ type, ... }]
  rev            Int       @default(1)    // +1 per saved change; optimistic-lock token
  publishedRev   Int?                     // rev included in the latest published version; rev > publishedRev = unpublished change
  createdById    String?
  createdBy      User?     @relation("ItemCreatedBy", fields: [createdById], references: [id], onDelete: SetNull)
  updatedById    String?
  updatedBy      User?     @relation("ItemUpdatedBy", fields: [updatedById], references: [id], onDelete: SetNull)
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt
  revisions      ItemRevision[]

  @@index([category, enabled])
}

// Per-item history: who changed what, with before/after. Append-only.
model ItemRevision {
  id            String   @id @default(cuid())
  itemId        String
  item          Item     @relation(fields: [itemId], references: [id], onDelete: Restrict)
  rev           Int
  action        String                    // create | update | disable | enable | seed
  before        Json?
  after         Json
  changedFields String[]                  // e.g. ["weightKg","wearable.insulationC"]
  actorId       String?
  actor         User?    @relation(fields: [actorId], references: [id], onDelete: SetNull)
  at            DateTime @default(now())

  @@unique([itemId, rev])
  @@index([at])
}

// Immutable published snapshots; the API serves the highest version. Rollback = new version copying an old payload.
model CatalogVersion {
  version       Int      @id @default(autoincrement())
  schemaVersion Int
  payload       Json                     // {schemaVersion, settings, items}; version, hash and publishedAt are added on read from the columns
  hash          String                   // sha256 hex of canonical {schemaVersion, settings, items}
  itemCount     Int
  note          String?                  // admin's change note, max 200
  restoredFrom  Int?                     // set for a rollback
  publishedById String?
  publishedBy   User?    @relation(fields: [publishedById], references: [id], onDelete: SetNull)
  publishedAt   DateTime @default(now())
}

// Singleton for `settings` (barePockets, ...), edited like an item and published with the catalog.
model CatalogSettings {
  id        Int      @id @default(1)
  data      Json
  rev       Int      @default(1)
  updatedAt DateTime @updatedAt
  updatedById String?
}

// OfficialServer gets: itemsVersionApplied Int? (from the optional heartbeat field items_version)
```
Audit (existing `AuditLog`, same transaction, ids/versions only, no values): `ITEM_CREATED`, `ITEM_UPDATED` (meta `{rev, changedFields}`), `ITEM_DISABLED`, `ITEM_ENABLED`, `CATALOG_PUBLISHED` (meta `{version, itemCount, changedItems}`), `CATALOG_ROLLED_BACK` (meta `{version, restoredFrom}`), `CATALOG_SEEDED`. `ItemRevision` carries the full before/after for the UI history.

Publish transaction: lock a catalog row, validate the whole draft, build the payload, insert `CatalogVersion`, set `Item.publishedRev = rev`, write audit. The next heartbeat reports the new `itemsVersion` (read as `max(version)`), so no separate counter is needed (a same-transaction `ModerationCounter` bump, as for roster/bans, is the alternative if the team prefers one mechanism).

---------------------------------------------------------------------------------------------------

## 7. Admin surface (website)

- Pages (guarded `requireAdminPage()`, site admins; Q for Lead: should Publish/Rollback be owner-only?): `/admin/items` (table: search, category/enabled filter, columns id, name, category, size, weight, stack, effects summary, unpublished flag), `/admin/items/new`, `/admin/items/[id]` (form by section: Basics, Inventory, Durability, Effects, Wearable and container, Water/wetness; plus history from `ItemRevision`), `/admin/items/versions` (published versions, diff vs previous, Publish, Rollback, per-server "applied version").
- Routes (guarded `adminOrNull()`, one POST per action like the existing admin routes): `POST /api/admin/items` (create), `POST /api/admin/items/[id]` (update with `expectedRev`), `POST /api/admin/items/[id]/disable` and `/enable`, `POST /api/admin/items/publish`, `POST /api/admin/items/rollback`.
- Seed: the repo ships `src/lib/items/seed.v1.json` (bundled with the app; `_`-prefixed provenance keys such as `_source` are dropped on import, the source repo/commit go into the audit meta). One-time import: owner-only `POST /api/admin/items/seed` (no body) or `npm run items:seed` (`--check` validates only; dev/ops, needs tsx). It creates the 87 items and published version 1 only if the catalog is empty (409 `catalog_not_empty` otherwise), audited as `CATALOG_SEEDED`.
- PR 1 API (JSON bodies, JSON responses, `forbidden` 403 for non-owners): `POST /api/admin/items/publish` `{note?}` -> `{ok, version, hash, itemCount, warnings}`, 409 `no_changes`/`empty_catalog`, 422 `{error:"invalid_catalog", errors, warnings}`; `POST /api/admin/items/rollback` `{version, note?}` -> `{ok, version, hash, restoredFrom, warnings}`, 404 `not_found`, 409 `no_changes`. Rollback publishes the old content as a NEW version, keeps items added later (disabled), and resets the draft to the restored content (`rollback` revisions).
- PR 3 confirm guards: `POST /api/admin/items/publish` accepts an optional `expectedDraftHash` (the draft hash the publish page previewed); a different current draft answers 409 `draft_changed`. `POST /api/admin/items/rollback` accepts an optional `expectedLatest` (the live version the dialog showed); a newer live version answers 409 `version_changed`. (Both are now required, see the next bullet.)
- Confirm fields are **required** (400 `invalid input` if missing or wrong; the check runs after the owner check, so non-owners still get 403): `publish` needs `expectedDraftHash`; `rollback` needs `version`, `confirmVersion` (must equal `version`, the typed confirmation) and `expectedLatest`; `seed` needs `{"confirm":"SEED"}`. Save-and-publish (`publish:true` on an item save) is unchanged: it saves and publishes in one transaction.
- PR 3 pages: `/admin/items/publish` (draft vs live diff, publish-gate errors and warnings, servers behind, owner-only Publish with a confirm), `/admin/items/versions` (version, hash, publishedAt, publisher, item count, note, servers behind), `/admin/items/versions/{v}` (diff against the previous version or `?against=N`, the items, and owner-only Rollback with a typed confirmation), and the owner-only seed import button on an empty `/admin/items`. Site admins see the preview, versions and diffs read-only.
- Delivery slices (each a PR, auto-merge after Lead review): (1) migration + zod/validation + seed import + `GET .../items` + heartbeat `itemsVersion`/`items_version` + docs/ITEMS.md + unit/integration tests; (2) list/create/edit/disable UI + audit/history; (3) publish/versions/rollback UI.

---------------------------------------------------------------------------------------------------

## 8. Seed (`src/lib/items/seed.v1.json`)
- 67 items, in `ItemDatabase.asset` order (`netIndex` 0..66), generated from the committed `.asset` files at game main `3dfae3834303edace02a7931dfb8f54fc6dc898a`, each item with a `_source` path.
- Source: `Assets/_Project/Data/Items/ItemDatabase.asset` (order), `Assets/_Project/Data/Items/*.asset` (66 definitions) and `Assets/_Project/Data/Weapon_Pistol.asset` (netIndex 0).
- `cloth_vest_tactical` (`netIndex` 67, slot `vest`) was added to match game commit `14685039` (Gitea game PR #7), so the seed now has 68 items (`netIndex` 0..67). If the published catalog lacks `cloth_vest_tactical`, the game server rejects it as `item_removed`.
- 19 items (`netIndex` 68..86: `att_optic_scope` .. `cloth_backpack_tactical`, including the baked weapon `weapon_crowbar` at 85, `Assets/_Project/Data/Items/Weapon_weapon_crowbar.asset`) were appended, copied exactly from the game's `docs/items/item-definitions.seed.json` at main `d19e76b921f0fe23fdfc903a51ff02aaefae090e` (Gitea game PR #7), so the seed now has 87 items (`netIndex` 0..86). They carry no `_source`.
- Checked against the section 5 rules with a script: 0 violations (all ids/netIndex unique and contiguous, every non-hands-only item fits some container grid).
- Never invented: `waterproofing`, `wetnessAbsorption` (all 22 wearables) and `container.maxWeightKg` (all containers) are null. Weapon combat stats and art/presentation fields are not in the seed.
- PR 2: 15 descriptions replaced with game PR #180's `docs/items/item-definitions.seed.json` (YAML line wraps and quotes fixed; diffed: only those 15 `description` values differ), and `settings.baseCarryKg` 25 / `baseSlots` 18 from the player prefab.
- TWAZ-112: `water` effects added to `food_canned` (+10), `food_canned_large` (+15), `food_meat_raw` (+4) and `food_jerky` (-5) to match game commit `51e23691` (PR #183).
- Mapping notes for the importer are in the seed's `_mapping`.

---------------------------------------------------------------------------------------------------

## 9. Open questions for Unity Developer (TWAZ-104): answered, see section 11

1. Client sync: your TWAZ-104 plan says "client sync by hash + full payload on join". Confirm: the website serves only the dedicated server; the server sends clients the catalog (or a diff) over netcode keyed by `hash`; clients never contact the website and never hold a server secret. Which fields do clients need (UI grid sizes, tooltip numbers, drag prediction in `InventoryRules`)? Should `hash` cover exactly `{schemaVersion, settings, items}` as proposed?
2. `netIndex`: confirm it is the index in `ItemDatabase.items` (short, append-only) and the website may allocate `max+1` for items created in the admin UI. How do older client builds treat an index they don't have (reject join via `build_family`/`protocol_version` bump, or ignore)? Is an item created on the website with no art/prefab OK (placeholder tile/box as `ItemDefinition` says)?
3. Weapons: seed includes only the inventory-level fields of the 8 weapons (size, weight, durability, ammoType). Confirm combat tuning (`WeaponDefinition` damage/range/spread/recoil/audio/grip poses) stays out of v1, and whether `WeaponKind` or accepts-suppressor/optic/grip flags should be exposed.
4. Wetness/waterproofing: there is no item-level field today. Do you want `wearable.waterproofing` (0..1: share of rain/precipitation soak blocked while worn) and `wearable.wetnessAbsorption`? What exactly should each do in `SurvivalStats` (it has `Wetness`, `WetChill`, `RainSoak`, `DryPerSecond`)? How are values combined across paper-doll slots (sum capped like insulation, max, or product)? Should insulation drop while wet?
5. Confirm the `warmth` split: wearable `warmth` becomes `wearable.insulationC` (cap 30 applied in code), consumable `warmth` becomes `effects[warmth]`. Is `ConsumeRules`/`Consumable` the only consumer of effects?
6. Durability: is `durabilityMax` (uses for melee, battery units 1000 for flashlights and NVG) enough, or do you want separate `batteryUnits`? `NetItemStack.Durability` is a short, so max 32767: OK?
7. Capacity: today capacity = grid cells (`container.w x h`) + `carryBonusKg`; grids have no weight cap. Do you want `container.maxWeightKg` (null = unlimited)? Is `slotBonus` (unlocks legacy Main slots, `baseSlots` 18) still live, or can it be dropped from the contract (it also derives a grid when `containerW/H` = 0; every current item has explicit `containerW/H`)?
8. `settings`: want `barePockets` 2x2 and `maxClothingInsulationC` 30 editable? Are `baseCarryWeight` and `baseSlots` overridden in the player prefab (the seed leaves them null until you give the real values)? Should crates/cupboards (`LootContainer.slots`, loot tables) get a phase-2 `worldContainers` section?
9. Mid-session semantics: when a reload arrives with players online, does the game apply immediately or at a safe point? What happens to a worn container whose grid shrinks while holding items (`InventoryMigration.RelocateInto` leftover)? What does `enabled: false` mean (no new spawns/loot/spawnItems power only, existing stacks stay valid and resolvable)?
10. Limits: max grid dimension the UI supports (I propose item 1..12, container 1..10), max `stackMax` (propose 9999; `NetItemStack.Count` is a short), `displayName` length. Say if any is too loose.
11. Failure behavior: confirm fallback order (last good cached payload on disk, then baked ScriptableObject defaults), validation of the payload on the game side, never crash, and where the cache file lives. Are you OK adding optional `items_version` to the heartbeat body and reading `itemsVersion` from the heartbeat response?
12. Forward compatibility: must the game ignore unknown `effects[].type`, unknown item keys and unknown `category`/`grantsMod` strings (log once, skip the item or field), and reject a higher `schemaVersion`?
13. Authority on conflict: for an id present in both baked assets and the catalog, does the catalog override only the contract fields (and the rest, art/combat, stay baked)? For an id in assets but missing from the catalog, keep baked values? (The seed covers all 87 today.)

## 10. Lead / Nick questions (answered 2026-12-04 23:43, see section 0)
- Site admins or owner only for Publish/Rollback and Seed import?
- Is a draft/publish split wanted, or save-and-live per edit? (Proposed: draft + one Publish with a change note, so a half-edited catalog never reaches servers, plus a "Save and publish" shortcut.)
- OK to deviate from `/api/server/items` to `/api/servers/{id}/items` (reuses auth/limits/proxy)?

---------------------------------------------------------------------------------------------------

## 11. Unity Developer's answers (game main 3dfae383, applied in PR 2)
Full text: game PR #180 `docs/items/CONTRACT_ANSWERS.md`. The 9 PR 1 assumptions are confirmed; changes applied:
- `netIndex`: int16, append-only, allocated max+1 <= 32766, contiguous 0..N-1. Unchanged from PR 1 (now with a `catalog_full` error).
- Limits: `stackMax` 1..999 (was 9999), `displayName` 1..48 (was 64), `weightKg` 0..200 (was 1000), effect amounts <= 100 (was 1000), bleed levels 1..3 (was 5), size warn above 8. Settings ranges as in 3.4.
- Publish checks: no warmth effect on clothing; torches and NVG keep `durabilityMax == 1000`; category `weapon` is fixed to the 9 baked weapons; weapons edit only size, weight, stack, durability and ammoType.
- `baseSlots` and `slotBonus` are read-only (legacy flat inventory). Seed settings `baseCarryKg` 25, `baseSlots` 18.
- `wetnessAbsorption` >= 0 accepted, ignored by the game in v1. Waterproofing: worn coverage-weighted `W = 0.40 body + 0.30 legs + 0.15 head + 0.15 feet`, scales weather soak only.
- Hash pinned (3.6) with test vectors; the PR 1 hash function already produced these bytes except for a description containing a tab or CR (the seed hash is the same `ed39051e...`); PR 2 makes the rule explicit (code-point key order, `_` keys dropped, items sorted by netIndex) and forbids control characters other than `\n` in descriptions so the C# escaping matches.
- Game side: one invalid item, an unknown enum string, a higher `schemaVersion` or an `id`/`netIndex` pair that disagrees with the baked database rejects the whole payload (keeps the last good catalog: memory, then `<save dir>/items/catalog.json`, then baked). Unknown keys and effect types are ignored and logged once. Disabled items stay in the payload; they stop new spawns only.

