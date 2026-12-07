-- Time de agentes, funil com qualificação, follow-up automático e resumo de encaminhamento.

-- CreateEnum
CREATE TYPE "TeamRole" AS ENUM ('RECEPCAO', 'VENDAS', 'FOLLOWUP', 'POS_VENDA', 'GERAL');
CREATE TYPE "StageKind" AS ENUM ('OPEN', 'WON', 'LOST');
CREATE TYPE "FollowUpStatus" AS ENUM ('SCHEDULED', 'SENT', 'SKIPPED', 'CANCELLED', 'FAILED');

-- Agentes: papel no time e quando receber conversas
ALTER TABLE "Agent" ADD COLUMN "handoffWhen" TEXT NOT NULL DEFAULT '',
ADD COLUMN "teamRole" "TeamRole" NOT NULL DEFAULT 'GERAL';
-- A ação registrar_interessado virou qualificar_lead
UPDATE "Agent" SET "allowedActions" = array_replace("allowedActions", 'registrar_interessado', 'qualificar_lead');

ALTER TABLE "Company" ADD COLUMN "qualificationFields" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Contact" ADD COLUMN "optedOutAt" TIMESTAMP(3);
ALTER TABLE "Handoff" ADD COLUMN "summary" JSONB;

-- Etapas do funil
CREATE TABLE "PipelineStage" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "kind" "StageKind" NOT NULL DEFAULT 'OPEN',
    CONSTRAINT "PipelineStage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PipelineStage_companyId_key_key" ON "PipelineStage"("companyId", "key");
ALTER TABLE "PipelineStage" ADD CONSTRAINT "PipelineStage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Etapas padrão para as empresas que já existem
INSERT INTO "PipelineStage" ("id", "companyId", "key", "name", "order", "kind")
SELECT 'stg_' || c."id" || '_' || s.key, c."id", s.key, s.name, s.ord, s.kind::"StageKind"
FROM "Company" c
CROSS JOIN (VALUES
  ('novo', 'Novo contato', 1, 'OPEN'),
  ('qualificado', 'Qualificado', 2, 'OPEN'),
  ('proposta', 'Proposta enviada', 3, 'OPEN'),
  ('agendado', 'Agendado', 4, 'WON'),
  ('perdido', 'Perdido', 5, 'LOST')
) AS s(key, name, ord, kind);

-- Leads: etapa no lugar do status
ALTER TABLE "Lead" ADD COLUMN "lostAt" TIMESTAMP(3),
ADD COLUMN "lostReason" TEXT,
ADD COLUMN "qualification" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "score" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "signals" TEXT[],
ADD COLUMN "source" TEXT,
ADD COLUMN "stageChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "stageId" TEXT,
ADD COLUMN "valueCents" INTEGER,
ADD COLUMN "wonAt" TIMESTAMP(3),
ALTER COLUMN "name" DROP NOT NULL;

UPDATE "Lead" l SET "stageId" = s."id",
  "score" = CASE l."status" WHEN 'SCHEDULED' THEN 100 ELSE 10 END,
  "wonAt" = CASE l."status" WHEN 'SCHEDULED' THEN l."updatedAt" END,
  "lostAt" = CASE l."status" WHEN 'LOST' THEN l."updatedAt" END
FROM "PipelineStage" s
WHERE s."companyId" = l."companyId"
  AND s."key" = CASE l."status" WHEN 'SCHEDULED' THEN 'agendado' WHEN 'LOST' THEN 'perdido' ELSE 'qualificado' END;

ALTER TABLE "Lead" ALTER COLUMN "stageId" SET NOT NULL;
ALTER TABLE "Lead" DROP COLUMN "status";
DROP TYPE "LeadStatus";
CREATE INDEX "Lead_companyId_stageId_idx" ON "Lead"("companyId", "stageId");
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "PipelineStage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Régua de follow-up
CREATE TABLE "FollowUpPolicy" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "agentId" TEXT,
    "steps" JSONB NOT NULL DEFAULT '[]',
    "closeAfterMinutes" INTEGER NOT NULL DEFAULT 1440,
    "quietStart" TEXT NOT NULL DEFAULT '21:00',
    "quietEnd" TEXT NOT NULL DEFAULT '08:00',
    "timezone" TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FollowUpPolicy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "FollowUpPolicy_companyId_key" ON "FollowUpPolicy"("companyId");

CREATE TABLE "FollowUp" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "leadId" TEXT,
    "step" INTEGER NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "status" "FollowUpStatus" NOT NULL DEFAULT 'SCHEDULED',
    "kind" TEXT,
    "text" TEXT,
    "reason" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FollowUp_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FollowUp_status_dueAt_idx" ON "FollowUp"("status", "dueAt");
CREATE INDEX "FollowUp_conversationId_status_idx" ON "FollowUp"("conversationId", "status");
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;
