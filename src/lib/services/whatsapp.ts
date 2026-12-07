// Conexão do número de WhatsApp (WAHA) vista pelo painel: status, QR Code e reinício.
// A chave da WAHA fica só no servidor; o navegador recebe apenas o status e a imagem do QR.

import type { Session } from "../auth";
import { wahaApi } from "../channels/waha";
import { prisma } from "../db";
import { NotFoundError } from "./handoff";
import { outboxSummary } from "./outbox";
import { ForbiddenError } from "./panel";

export interface WhatsappStatus {
  session: string;
  status: string;
  account?: string | null;
  qr?: string | null;
  error?: string;
  queue?: { queued: number; lastSentAt: Date | null; gapSeconds: number };
}

async function wahaAccount(session: Session) {
  const account = await prisma.channelAccount.findFirst({
    where: { companyId: session.companyId, provider: "WAHA", active: true },
  });
  if (!account) throw new NotFoundError("Nenhum número WAHA cadastrado: rode npm run waha:setup");
  return account;
}

export async function whatsappStatus(session: Session): Promise<WhatsappStatus> {
  const account = await wahaAccount(session);
  const name = encodeURIComponent(account.externalId);
  let s;
  try {
    s = await wahaApi("GET", `/api/sessions/${name}`);
  } catch {
    return { session: account.externalId, status: "OFFLINE", error: "WAHA fora do ar: rode npm run waha:up" };
  }
  if (!s.ok) return { session: account.externalId, status: "MISSING", error: "Sessão não existe: rode npm run waha:setup" };
  const status: string = s.data?.status ?? "UNKNOWN";
  // Sessão parada ou com falha: tenta subir de novo sozinha
  if (status === "STOPPED") await wahaApi("POST", `/api/sessions/${name}/start`).catch(() => null);
  if (status === "FAILED") await wahaApi("POST", `/api/sessions/${name}/restart`).catch(() => null);
  let qr: string | null = null;
  if (status === "SCAN_QR_CODE") {
    const q = await wahaApi("GET", `/api/${name}/auth/qr?format=image`).catch(() => null);
    if (q?.ok && q.data?.data) qr = `data:${q.data.mimetype ?? "image/png"};base64,${q.data.data}`;
  }
  const queue = await outboxSummary(account.id);
  const me = s.data?.me as { id?: string; pushName?: string } | null | undefined;
  return {
    session: account.externalId,
    status,
    account: me ? [me.pushName, me.id?.split("@")[0]].filter(Boolean).join(" · ") : null,
    qr,
    queue,
  };
}

export async function whatsappAction(session: Session, action: string): Promise<void> {
  if (session.role !== "ADMIN") throw new ForbiddenError("Apenas administradores");
  const account = await wahaAccount(session);
  const name = encodeURIComponent(account.externalId);
  if (action === "restart") await wahaApi("POST", `/api/sessions/${name}/restart`);
  else if (action === "logout") {
    await wahaApi("POST", `/api/sessions/${name}/logout`);
    await wahaApi("POST", `/api/sessions/${name}/start`).catch(() => null);
  } else throw new NotFoundError("Ação desconhecida");
}
