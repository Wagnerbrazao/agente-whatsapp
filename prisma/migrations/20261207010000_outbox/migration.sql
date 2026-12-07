CREATE TYPE "OutboxStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED');

ALTER TABLE "ChannelAccount" ADD COLUMN "sendingUntil" TIMESTAMP(3);

CREATE TABLE "OutboundMessage" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "channelAccountId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "messageId" TEXT,
    "chatKey" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "humanize" BOOLEAN NOT NULL DEFAULT true,
    "status" "OutboxStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    CONSTRAINT "OutboundMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OutboundMessage_channelAccountId_status_createdAt_idx" ON "OutboundMessage"("channelAccountId", "status", "createdAt");
CREATE INDEX "OutboundMessage_channelAccountId_sentAt_idx" ON "OutboundMessage"("channelAccountId", "sentAt");
