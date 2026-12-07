// Simulador do painel: entra pelo MESMO serviço do webhook (receiveInbound),
// com canal SIMULATOR (nada é enviado para fora). Responde de forma síncrona.
import { z } from "zod";
import { json, withSession } from "@/lib/api";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/lib/services/handoff";
import { receiveInbound } from "@/lib/services/inbound";
import { normalizePhone } from "@/lib/util";

const schema = z.object({
  agentId: z.string(),
  phone: z.string(),
  name: z.string().trim().max(80).optional(),
  text: z.string().trim().min(1).max(4000),
  externalId: z.string().min(4).max(120),
});

export const POST = withSession(async (req, session) => {
  const input = schema.parse(await req.json());
  const agent = await prisma.agent.findFirst({ where: { id: input.agentId, companyId: session.companyId } });
  if (!agent) throw new NotFoundError("Agente não encontrada");
  const phone = normalizePhone(input.phone);
  if (!phone) return json({ error: "Telefone inválido: use DDD + número" }, 422);

  const result = await receiveInbound({
    provider: "simulator",
    externalId: `${session.companyId}:${input.externalId}`,
    companyId: session.companyId,
    agentId: agent.id,
    channel: "SIMULATOR",
    phone,
    name: input.name || null,
    text: input.text,
  });
  return json(result);
});
