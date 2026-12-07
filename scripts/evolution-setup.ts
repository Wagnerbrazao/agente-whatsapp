// Configura a Evolution API local para o número de teste:
//  1. cria a instância (se não existir)
//  2. registra o webhook apontando para o app, com o token secreto
//  3. gera o QR Code para conectar o WhatsApp (salvo em evolution-qr.png)
//
// Pré-requisitos: npm run whatsapp:up  e  npm run dev  rodando.

import { writeFileSync } from "node:fs";

const base = (process.env.EVOLUTION_API_URL ?? "http://localhost:8085").replace(/\/$/, "");
const apikey = process.env.EVOLUTION_API_KEY ?? "";
const instance = process.env.EVOLUTION_INSTANCE ?? "drywash-teste";
const token = process.env.EVOLUTION_WEBHOOK_TOKEN ?? "";
const webhookBase = process.env.EVOLUTION_WEBHOOK_URL ?? "http://host.docker.internal:3100/api/webhooks/evolution";

if (!apikey || !token) {
  console.error("Defina EVOLUTION_API_KEY e EVOLUTION_WEBHOOK_TOKEN no .env");
  process.exit(1);
}

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", apikey },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* texto puro */
  }
  return { ok: res.ok, status: res.status, data };
}

async function main() {
  const list = await api("GET", `/instance/fetchInstances?instanceName=${encodeURIComponent(instance)}`);
  const exists = list.ok && Array.isArray(list.data) && list.data.length > 0;
  if (!exists) {
    const created = await api("POST", "/instance/create", {
      instanceName: instance,
      integration: "WHATSAPP-BAILEYS",
      qrcode: true,
    });
    if (!created.ok) throw new Error(`Falha ao criar instância (${created.status}): ${JSON.stringify(created.data)}`);
    console.log(`Instância criada: ${instance}`);
  } else {
    console.log(`Instância já existe: ${instance}`);
  }

  const url = `${webhookBase}?token=${encodeURIComponent(token)}`;
  let hook = await api("POST", `/webhook/set/${instance}`, {
    webhook: { enabled: true, url, byEvents: false, base64: false, events: ["MESSAGES_UPSERT"] },
  });
  if (!hook.ok) {
    // formato antigo da v2.0
    hook = await api("POST", `/webhook/set/${instance}`, {
      enabled: true,
      url,
      webhookByEvents: false,
      webhookBase64: false,
      events: ["MESSAGES_UPSERT"],
    });
  }
  if (!hook.ok) throw new Error(`Falha ao registrar webhook (${hook.status}): ${JSON.stringify(hook.data)}`);
  console.log(`Webhook registrado: ${webhookBase}?token=***`);

  // Proxy opcional para a conexão do número (use proxy residencial/móvel do Brasil; proxy de datacenter
  // ou gratuito aumenta o risco de bloqueio em vez de reduzir).
  const proxyHost = process.env.EVOLUTION_PROXY_HOST;
  if (proxyHost) {
    const proxy = await api("POST", `/proxy/set/${instance}`, {
      enabled: true,
      host: proxyHost,
      port: process.env.EVOLUTION_PROXY_PORT ?? "",
      protocol: process.env.EVOLUTION_PROXY_PROTOCOL ?? "http",
      username: process.env.EVOLUTION_PROXY_USERNAME ?? "",
      password: process.env.EVOLUTION_PROXY_PASSWORD ?? "",
    });
    if (!proxy.ok) throw new Error(`Falha ao configurar o proxy (${proxy.status}): ${JSON.stringify(proxy.data)}`);
    console.log(`Proxy configurado: ${process.env.EVOLUTION_PROXY_PROTOCOL ?? "http"}://${proxyHost}:${process.env.EVOLUTION_PROXY_PORT ?? ""}`);
  } else {
    await api("POST", `/proxy/set/${instance}`, { enabled: false, host: "", port: "", protocol: "http", username: "", password: "" });
    console.log("Sem proxy: o número conecta pela sua internet (EVOLUTION_PROXY_HOST vazio).");
  }

  // Comportamento mais "humano" da instância: não rejeita ligações, não fica sempre online, não lê status.
  await api("POST", `/settings/set/${instance}`, {
    rejectCall: false,
    msgCall: "",
    groupsIgnore: true,
    alwaysOnline: false,
    readMessages: true,
    readStatus: false,
    syncFullHistory: false,
  });

  const state = await api("GET", `/instance/connectionState/${instance}`);
  if (state.data?.instance?.state === "open") {
    console.log("WhatsApp já conectado. Mande uma mensagem para o número de teste.");
    return;
  }
  // Alternativa ao QR: código de 8 dígitos (WhatsApp > Aparelhos conectados > Conectar com número de telefone)
  //   npm run whatsapp:setup -- 5562999999999
  const pairNumber = (process.argv[2] ?? "").replace(/\D/g, "");
  const qr = await api("GET", `/instance/connect/${instance}${pairNumber ? `?number=${pairNumber}` : ""}`);
  const b64: string | undefined = qr.data?.base64;
  if (b64) {
    writeFileSync("evolution-qr.png", Buffer.from(b64.replace(/^data:image\/png;base64,/, ""), "base64"));
    console.log("QR Code salvo em evolution-qr.png: abra e leia com o WhatsApp do número de teste");
    console.log("(WhatsApp > Aparelhos conectados > Conectar aparelho).");
  }
  if (qr.data?.pairingCode) console.log(`Código de pareamento: ${qr.data.pairingCode}`);
  console.log(`Gerenciador da Evolution: ${base}/manager`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
