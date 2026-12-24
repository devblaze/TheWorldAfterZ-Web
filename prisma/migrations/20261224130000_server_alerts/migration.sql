-- Alerts POSTed by official servers (docs/server-alerts.md), e.g. a corrupt world DB. Admin-only to read and acknowledge.

-- CreateTable
CREATE TABLE "ServerAlert" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedById" TEXT,

    CONSTRAINT "ServerAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServerAlert_createdAt_idx" ON "ServerAlert"("createdAt");

-- CreateIndex
CREATE INDEX "ServerAlert_acknowledgedAt_createdAt_idx" ON "ServerAlert"("acknowledgedAt", "createdAt");

-- CreateIndex
CREATE INDEX "ServerAlert_serverId_createdAt_idx" ON "ServerAlert"("serverId", "createdAt");

-- AddForeignKey
ALTER TABLE "ServerAlert" ADD CONSTRAINT "ServerAlert_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "OfficialServer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServerAlert" ADD CONSTRAINT "ServerAlert_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
