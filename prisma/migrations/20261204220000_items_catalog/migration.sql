-- Item catalog (docs/items/CONTRACT.md): draft items, per-item revisions, published catalog versions, settings singleton,
-- and what each official server reports (items_version, capabilities) in its heartbeat.

-- AlterTable
ALTER TABLE "OfficialServer" ADD COLUMN     "capabilities" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "itemsVersionApplied" INTEGER;

-- CreateTable
CREATE TABLE "Item" (
    "id" TEXT NOT NULL,
    "netIndex" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "displayName" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL,
    "weightKg" DOUBLE PRECISION NOT NULL,
    "stackMax" INTEGER NOT NULL DEFAULT 1,
    "sizeW" INTEGER NOT NULL DEFAULT 1,
    "sizeH" INTEGER NOT NULL DEFAULT 1,
    "handsOnly" BOOLEAN NOT NULL DEFAULT false,
    "durabilityMax" INTEGER,
    "ammoType" TEXT,
    "grantsMod" TEXT,
    "wearable" JSONB,
    "container" JSONB,
    "effects" JSONB NOT NULL DEFAULT '[]',
    "rev" INTEGER NOT NULL DEFAULT 1,
    "publishedRev" INTEGER,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItemRevision" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "rev" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB NOT NULL,
    "changedFields" TEXT[],
    "actorId" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ItemRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CatalogVersion" (
    "version" SERIAL NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "hash" TEXT NOT NULL,
    "itemCount" INTEGER NOT NULL,
    "note" TEXT,
    "restoredFrom" INTEGER,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CatalogVersion_pkey" PRIMARY KEY ("version")
);

-- CreateTable
CREATE TABLE "CatalogSettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "data" JSONB NOT NULL,
    "rev" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Item_netIndex_key" ON "Item"("netIndex");

-- CreateIndex
CREATE INDEX "Item_category_enabled_idx" ON "Item"("category", "enabled");

-- CreateIndex
CREATE INDEX "ItemRevision_at_idx" ON "ItemRevision"("at");

-- CreateIndex
CREATE UNIQUE INDEX "ItemRevision_itemId_rev_key" ON "ItemRevision"("itemId", "rev");

-- AddForeignKey
ALTER TABLE "Item" ADD CONSTRAINT "Item_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Item" ADD CONSTRAINT "Item_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemRevision" ADD CONSTRAINT "ItemRevision_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItemRevision" ADD CONSTRAINT "ItemRevision_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CatalogVersion" ADD CONSTRAINT "CatalogVersion_publishedById_fkey" FOREIGN KEY ("publishedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CatalogSettings" ADD CONSTRAINT "CatalogSettings_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Settings is a singleton row.
ALTER TABLE "CatalogSettings" ADD CONSTRAINT "CatalogSettings_singleton" CHECK ("id" = 1);
