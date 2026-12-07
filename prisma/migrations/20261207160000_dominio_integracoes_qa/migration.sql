
-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "brandColor" TEXT,
ADD COLUMN     "brandName" TEXT,
ADD COLUMN     "customDomain" TEXT,
ADD COLUMN     "domainVerifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ApiEndpoint" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "whenToUse" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'GET',
    "url" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '[]',
    "bodyTemplate" TEXT,
    "authType" TEXT NOT NULL DEFAULT 'none',
    "authHeader" TEXT,
    "secretEnc" TEXT,
    "jsonPath" TEXT,
    "timeoutMs" INTEGER NOT NULL DEFAULT 8000,
    "retries" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "agentIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiEndpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QaCase" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "expect" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QaCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QaRun" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "passed" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "results" JSONB NOT NULL DEFAULT '[]',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "QaRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ApiEndpoint_companyId_toolName_key" ON "ApiEndpoint"("companyId", "toolName");

-- CreateIndex
CREATE INDEX "QaCase_companyId_idx" ON "QaCase"("companyId");

-- CreateIndex
CREATE INDEX "QaRun_companyId_startedAt_idx" ON "QaRun"("companyId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Company_customDomain_key" ON "Company"("customDomain");

