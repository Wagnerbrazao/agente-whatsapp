// Configura a WAHA local para o número de teste:
//  1. cadastra o canal WAHA no banco (mesma empresa e agente de entrada do canal atual) e desativa a Evolution
//  2. cria/atualiza a sessão com o webhook (token secreto em cabeçalho) e inicia
//  3. salva o QR Code em waha-qr.png, ou mostra o código de pareamento:
//       npm run waha:setup -- 5562999999999
//
// Pré-requisitos: npm run waha:up  e  npm run dev  rodando.

import { writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

const base = (process.env.WAHA_API_URL ?? "http://localhost:3101").replace(/\/$/, "");
const apiKey = process.env.WAHA_API_KEY ?? "";
const session = process.env.WAHA_SESSION ?? "default";
const token = process.env.WAHA_WEBHOOK_TOKEN ?? "";
const webhookUrl = process.env.WAHA_WEBHOOK_URL ?? "http://host.docker.internal:3100/api/webhooks/waha";
const pairNumber = (process.argv[2] ?? "").replace(/\D/g, "");

if (!apiKey || !token) {
  console.error("Defina WAHA_API_KEY e WAHA_WEBHOOK_TOKEN no .env");
  process.exit(1);
}

async function api(method: string, path: string, body?: unknown, accept = "application/json") {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Accept: accept, "X-Api-Key": apiKey },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* texto puro */
  }
  return { ok: res.ok, status: res.status, data };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function registerChannel() {
  const prisma = new PrismaClient();
  try {
    const existing = await prisma.channelAccount.findUnique({
      where: { provider_externalId: { provider: "WAHA", externalId: session } },
    });
    if (existing) {
      if (!existing.active) await prisma.channelAccount.update({ where: { id: existing.id }, data: { active: true } });
      console.log("Canal WAHA já cadastrado no painel.");
    } else {
      const current = await prisma.channelAccount.findFirst({ where: { provider: "EVOLUTION" }, orderBy: { id: "asc" } });
      const company = current ?? (await prisma.company.findFirst({ orderBy: { createdAt: "asc" }, include: { agents: true } }));
      if (!company) throw new Error("Nenhuma empresa no banco: rode npm run db:seed");
      const companyId = "companyId" in company ? company.companyId : company.id;
      const agentId =
        "agentId" in company
          ? company.agentId
          : (await prisma.agent.findFirstOrThrow({ where: { companyId, active: true }, orderBy: { createdAt: "asc" } })).id;
      await prisma.channelAccount.create({
        data: { companyId, agentId, provider: "WAHA", externalId: session, displayName: "WhatsApp de teste (WAHA)" },
      });
      console.log("Canal WAHA cadastrado no painel (mesmo agente de entrada da Evolution).");
    }
    const off = await prisma.channelAccount.updateMany({ where: { provider: "EVOLUTION", active: true }, data: { active: false } });
    if (off.count) console.log("Canal Evolution desativado no painel (o número agora é atendido pela WAHA).");
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  // espera a WAHA subir
  for (let i = 0; ; i++) {
    const ping = await api("GET", "/api/sessions?all=true").catch(() => null);
    if (ping?.ok) break;
    if (ping && (ping.status === 401 || ping.status === 403)) throw new Error("WAHA recusou a WAHA_API_KEY do .env");
    if (i > 40) throw new Error(`WAHA não respondeu em ${base}. Rode npm run waha:up`);
    await sleep(3000);
  }

  await registerChannel();

  const config = {
    webhooks: [
      {
        url: webhookUrl,
        events: ["message", "session.status"],
        customHeaders: [{ name: "x-webhook-token", value: token }],
        retries: { policy: "exponential", delaySeconds: 2, attempts: 6 },
      },
    ],
    client: { deviceName: "Atendimento", browserName: "Chrome" },
  };
  const got = await api("GET", `/api/sessions/${session}`);
  if (got.ok) {
    const upd = await api("PUT", `/api/sessions/${session}`, { name: session, config });
    if (!upd.ok) throw new Error(`Falha ao atualizar a sessão (${upd.status}): ${JSON.stringify(upd.data)}`);
    console.log(`Sessão atualizada: ${session}`);
  } else {
    const created = await api("POST", "/api/sessions", { name: session, start: true, config });
    if (!created.ok) throw new Error(`Falha ao criar a sessão (${created.status}): ${JSON.stringify(created.data)}`);
    console.log(`Sessão criada: ${session}`);
  }
  await api("POST", `/api/sessions/${session}/start`);
  console.log(`Webhook registrado: ${webhookUrl} (token no cabeçalho x-webhook-token)`);

  let status = "";
  for (let i = 0; i < 40; i++) {
    status = (await api("GET", `/api/sessions/${session}`)).data?.status ?? "";
    if (status === "WORKING" || status === "SCAN_QR_CODE" || status === "FAILED") break;
    await sleep(2000);
  }
  if (status === "WORKING") {
    const me = (await api("GET", `/api/sessions/${session}/me`)).data;
    console.log(`WhatsApp já conectado${me?.pushName ? ` (${me.pushName})` : ""}. Mande uma mensagem para o número.`);
    return;
  }
  if (status === "FAILED") {
    console.log("Sessão em FAILED: reiniciando...");
    await api("POST", `/api/sessions/${session}/restart`);
    console.log("Rode npm run waha:setup de novo em alguns segundos.");
    return;
  }
  if (status !== "SCAN_QR_CODE") throw new Error(`Sessão não ficou pronta para conectar (status: ${status || "desconhecido"})`);

  if (pairNumber) {
    const code = await api("POST", `/api/${session}/auth/request-code`, { phoneNumber: pairNumber });
    if (!code.ok) throw new Error(`Falha ao pedir código (${code.status}): ${JSON.stringify(code.data)}`);
    console.log(`Código de pareamento: ${code.data?.code}`);
    console.log("No celular: Dispositivos conectados > Conectar dispositivo > Conectar com número de telefone.");
    return;
  }
  const qr = await api("GET", `/api/${session}/auth/qr?format=image`);
  const b64: string | undefined = qr.data?.data;
  if (!b64) throw new Error(`QR indisponível (${qr.status}): ${JSON.stringify(qr.data).slice(0, 200)}`);
  writeFileSync("waha-qr.png", Buffer.from(b64, "base64"));
  console.log("QR Code salvo em waha-qr.png (vale cerca de 1 minuto).");
  console.log("No celular: WhatsApp > Dispositivos conectados > Conectar dispositivo.");
  console.log(`Ou pelo painel da WAHA, que renova o QR sozinho: ${base}/dashboard (usuário admin, senha WAHA_DASHBOARD_PASSWORD do .env)`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
