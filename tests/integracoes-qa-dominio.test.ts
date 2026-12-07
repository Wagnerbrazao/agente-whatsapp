// Integrações por endpoint, controle de qualidade e domínio personalizado.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/auth/login/route";
import { prisma } from "@/lib/db";
import { assertPublicUrl, callEndpoint, fillBody, fillUrl, jsonPath } from "@/lib/integrations/http-endpoint";
import { setProviderOverride } from "@/lib/llm";
import type { Session } from "@/lib/auth";
import { checkDomain, companyByHost, isAllowedDomain, updateBranding } from "@/lib/services/branding";
import { createEndpoint } from "@/lib/services/endpoints";
import { addDefaultCases, evaluate, runSuite } from "@/lib/services/qa";
import { ScriptedProvider, callTool, conversationOf, lastAgentText, reply, say, seed, toolResults } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
let admin: Session;

// API falsa do "sistema do cliente"
let server: Server;
let base = "";
const hits: Array<{ url: string; auth?: string; body: string }> = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits.push({ url: req.url ?? "", auth: req.headers.authorization, body });
      if (req.url?.startsWith("/pedidos/123")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: { status: "Saiu para entrega", itens: [{ nome: "Cera" }, { nome: "Pano" }] } }));
      } else if (req.url?.startsWith("/instavel")) {
        res.writeHead(503).end();
      } else res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  process.env.ENDPOINTS_ALLOW_PRIVATE = "";
});

beforeEach(async () => {
  s = await seed();
  hits.length = 0;
  const user = await prisma.user.findFirstOrThrow({ where: { email: "admin@drywash.local" } });
  admin = { userId: user.id, companyId: user.companyId, role: "ADMIN", unitId: null, name: user.name, exp: 0 };
});

describe("Integração por endpoint", () => {
  it("monta URL e corpo com variáveis escapadas e extrai com JSONPath", () => {
    expect(fillUrl("https://x.com/p/{{numero}}?q={{ q }}", { numero: "12/3", q: "a b" })).toBe("https://x.com/p/12%2F3?q=a%20b");
    expect(fillBody('{"n":"{{n}}"}', { n: 'a"b' })).toBe('{"n":"a\\"b"}');
    const data = { data: { status: "ok", itens: [{ nome: "A" }, { nome: "B" }] } };
    expect(jsonPath(data, "$.data.status")).toBe("ok");
    expect(jsonPath(data, "$.data.itens[1].nome")).toBe("B");
    expect(jsonPath(data, "$.data.itens[*].nome")).toEqual(["A", "B"]);
    expect(jsonPath(data, "$")).toEqual(data);
  });

  it("bloqueia http e endereços internos (SSRF)", async () => {
    process.env.ENDPOINTS_ALLOW_PRIVATE = "";
    await expect(assertPublicUrl("http://example.com/x")).rejects.toThrow("https");
    await expect(assertPublicUrl("https://127.0.0.1/x")).rejects.toThrow("interno");
    await expect(assertPublicUrl("https://192.168.0.10/x")).rejects.toThrow("interno");
    await expect(assertPublicUrl("https://[::1]/x")).rejects.toThrow("interno");
  });

  it("tenta de novo em 5xx e para em 404", async () => {
    process.env.ENDPOINTS_ALLOW_PRIVATE = "true";
    const ep = { method: "GET", bodyTemplate: null, authType: "none", authHeader: null, secretEnc: null, jsonPath: null, timeoutMs: 2000 };
    const fail = await callEndpoint({ ...ep, url: `${base}/instavel`, retries: 2 }, {});
    expect(fail).toMatchObject({ ok: false, status: 503, attempts: 3 });
    const missing = await callEndpoint({ ...ep, url: `${base}/pedidos/999`, retries: 2 }, {});
    expect(missing).toMatchObject({ ok: false, status: 404, attempts: 1 });
  });

  it("vira ferramenta só do agente liberado, com token cifrado e resultado pelo JSONPath", async () => {
    process.env.ENDPOINTS_ALLOW_PRIVATE = "true";
    const ep = await createEndpoint(admin, {
      name: "Consultar pedido",
      toolName: "consultar_pedido",
      whenToUse: "Use para consultar o status de um pedido quando o cliente perguntar.",
      method: "GET",
      url: `${base}/pedidos/{{numero}}`,
      params: [{ name: "numero", description: "Número do pedido", required: true }],
      authType: "bearer",
      secret: "tok-secreto",
      jsonPath: "$.data.status",
      agentIds: [s.bia.id],
    });
    expect(ep.secretEnc).toBeTruthy();
    expect(ep.secretEnc).not.toContain("tok-secreto");

    let offered: string[] = [];
    setProviderOverride(
      new ScriptedProvider([
        (req) => {
          offered = req.tools.map((t) => t.name);
          return callTool("api_consultar_pedido", { numero: "123" });
        },
        () => reply("Seu pedido saiu para entrega!"),
      ]),
    );
    await say(s.bia.id, "5562911110001", "Cadê meu pedido 123?");
    const conv = await conversationOf("5562911110001");
    expect(offered).toContain("api_consultar_pedido");
    expect(hits[0]).toMatchObject({ url: "/pedidos/123", auth: "Bearer tok-secreto" });
    const [res] = await toolResults(conv.id);
    expect(JSON.parse(res.content)).toEqual({ resultado: "Saiu para entrega" });
    expect(await lastAgentText(conv.id)).toContain("saiu para entrega");

    // Lídia não foi liberada: a ferramenta nem é oferecida e, se inventada, é negada
    let lidiaTools: string[] = [];
    setProviderOverride(
      new ScriptedProvider([
        (req) => {
          lidiaTools = req.tools.map((t) => t.name);
          return callTool("api_consultar_pedido", { numero: "123" });
        },
        () => reply("ok"),
      ]),
    );
    await say(s.lidia.id, "5562911110002", "pedido 123");
    const conv2 = await conversationOf("5562911110002");
    expect(lidiaTools).not.toContain("api_consultar_pedido");
    expect(JSON.parse((await toolResults(conv2.id))[0].content).erro).toBe("acao_nao_permitida");
    expect(hits).toHaveLength(1);
  });

  it("recusa variável na URL que não está na lista de dados", async () => {
    await expect(
      createEndpoint(admin, {
        name: "X",
        toolName: "xyz",
        whenToUse: "Use quando o cliente pedir algo específico.",
        method: "GET",
        url: "https://api.exemplo.com/{{id}}",
        params: [],
        authType: "none",
        agentIds: [],
      }),
    ).rejects.toThrow("{{id}}");
  });
});

describe("Controle de qualidade", () => {
  it("avalia ações, encaminhamento e texto", () => {
    expect(evaluate({ tool: "a", handoff: false }, { reply: "oi", tools: ["a"], handoff: false })).toEqual([]);
    expect(evaluate({ handoff: true }, { reply: "oi", tools: [], handoff: false })).toEqual(["devia encaminhar para humano"]);
    expect(evaluate({ noTool: "b", notContains: ["50%"] }, { reply: "Dou 50%", tools: ["b"], handoff: false })).toHaveLength(2);
    expect(evaluate({}, { reply: " ", tools: [], handoff: false })).toEqual(["o agente não respondeu"]);
  });

  it("roda a suíte em conversas de teste e registra o resultado", async () => {
    expect(await addDefaultCases(admin)).toBe(6);
    expect(await addDefaultCases(admin)).toBe(0);
    setProviderOverride(null); // provedor demo: determinístico
    const run = await runSuite(admin);
    expect(run.passed + run.failed).toBe(6);
    const results = run.results as Array<{ conversationId: string; name: string }>;
    const convs = await prisma.conversation.findMany({ where: { id: { in: results.map((r) => r.conversationId) } } });
    expect(convs).toHaveLength(6);
    expect(convs.every((c) => c.isTest && c.channel === "SIMULATOR" && c.status === "CLOSED")).toBe(true);
    expect(await prisma.handoff.count({ where: { conversationId: { in: convs.map((c) => c.id) }, status: { not: "RESOLVED" } } })).toBe(0);
  }, 60_000);
});

describe("Domínio personalizado", () => {
  const dns = (map: Record<string, { cname?: string[]; a?: string[] }>) => ({
    cname: async (h: string) => map[h]?.cname ?? [],
    a: async (h: string) => map[h]?.a ?? [],
  });

  it("verifica por CNAME ou pelo mesmo IP do servidor", async () => {
    process.env.APP_PUBLIC_HOST = "app.plataforma.com";
    process.env.APP_PUBLIC_IP = "";
    const resolver = dns({ "app.plataforma.com": { a: ["203.0.113.5"] }, "painel.drywash.com.br": { cname: ["app.plataforma.com."] }, "x.com.br": { a: ["203.0.113.5"] }, "y.com.br": { a: ["198.51.100.1"] } });
    expect((await checkDomain("painel.drywash.com.br", resolver)).ok).toBe(true);
    expect((await checkDomain("x.com.br", resolver)).ok).toBe(true);
    expect((await checkDomain("y.com.br", resolver)).ok).toBe(false);
  });

  it("normaliza, impede duplicado e só libera HTTPS e marca depois de verificado", async () => {
    process.env.APP_PUBLIC_HOST = "app.plataforma.com";
    await updateBranding(admin, { customDomain: "https://Painel.DryWash.com.br/", brandName: "DryWash", brandColor: "#e4572e" });
    const c = await prisma.company.findUniqueOrThrow({ where: { id: s.drywash.id } });
    expect(c.customDomain).toBe("painel.drywash.com.br");
    expect(await isAllowedDomain("painel.drywash.com.br")).toBe(false);
    expect(await companyByHost("painel.drywash.com.br:443")).toBeNull();
    expect(await isAllowedDomain("app.plataforma.com")).toBe(true);

    await prisma.company.update({ where: { id: c.id }, data: { domainVerifiedAt: new Date() } });
    expect(await isAllowedDomain("painel.drywash.com.br")).toBe(true);
    expect((await companyByHost("painel.drywash.com.br"))?.id).toBe(c.id);

    const petAdmin = await prisma.user.findFirstOrThrow({ where: { email: "admin@bichofeliz.local" } });
    await expect(
      updateBranding({ userId: petAdmin.id, companyId: s.pet.id, role: "ADMIN", unitId: null, name: "x", exp: 0 }, { customDomain: "painel.drywash.com.br" }),
    ).rejects.toThrow("outra empresa");
    await expect(updateBranding(admin, { customDomain: "nao é domínio" })).rejects.toThrow("domínio inválido");
  });

  it("no domínio da empresa, só os usuários dela entram", async () => {
    await prisma.company.update({ where: { id: s.drywash.id }, data: { customDomain: "painel.drywash.com.br", domainVerifiedAt: new Date() } });
    const req = (email: string, password: string) =>
      new Request("https://painel.drywash.com.br/api/auth/login", {
        method: "POST",
        headers: { host: "painel.drywash.com.br", "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
    expect((await login(req("admin@drywash.local", "drywash123"))).status).toBe(200);
    expect((await login(req("admin@bichofeliz.local", "bicho123"))).status).toBe(401);
  });
});
