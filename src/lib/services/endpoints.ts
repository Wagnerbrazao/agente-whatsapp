// Cadastro das integrações por endpoint (painel > Integrações).
import { z } from "zod";
import type { Session } from "../auth";
import { encryptSecret } from "../crypto";
import { prisma } from "../db";
import { EndpointBlockedError, assertPublicUrl, callEndpoint, paramsOf } from "../integrations/http-endpoint";
import { NotFoundError } from "./handoff";
import { requireAdmin } from "./panel";

const paramSchema = z.object({
  name: z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, "use letras minúsculas, números e _"),
  description: z.string().trim().min(3).max(200),
  required: z.boolean().default(true),
});

export const endpointSchema = z
  .object({
    name: z.string().trim().min(3).max(80),
    toolName: z.string().trim().regex(/^[a-z][a-z0-9_]{2,39}$/, "use letras minúsculas, números e _ (ex.: consultar_pedido)"),
    whenToUse: z.string().trim().min(15, "explique quando usar em uma frase").max(600),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    url: z.string().trim().url("URL inválida").max(500),
    params: z.array(paramSchema).max(8).default([]),
    bodyTemplate: z.string().trim().max(4000).nullable().optional(),
    authType: z.enum(["none", "bearer", "api_key", "basic"]),
    authHeader: z.string().trim().max(60).nullable().optional(),
    secret: z.string().max(2000).nullable().optional(),
    jsonPath: z.string().trim().max(200).nullable().optional(),
    timeoutMs: z.number().int().min(1000).max(30000).default(8000),
    retries: z.number().int().min(0).max(3).default(1),
    agentIds: z.array(z.string()).default([]),
  })
  .superRefine((v, ctx) => {
    const used = new Set([...v.url.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g), ...(v.bodyTemplate ?? "").matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((m) => m[1]));
    const declared = new Set(v.params.map((p) => p.name));
    for (const u of used) if (!declared.has(u)) ctx.addIssue({ code: "custom", path: ["params"], message: `a variável {{${u}}} não está na lista de dados` });
    if (v.authType !== "none" && !v.secret) ctx.addIssue({ code: "custom", path: ["secret"], message: "informe o token ou a chave" });
    if (v.bodyTemplate) {
      try {
        JSON.parse(v.bodyTemplate.replace(/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g, "x"));
      } catch {
        ctx.addIssue({ code: "custom", path: ["bodyTemplate"], message: "o corpo precisa ser JSON válido" });
      }
    }
  });

/** Lista para o painel, sem o segredo. */
export async function listEndpoints(session: Session) {
  const rows = await prisma.apiEndpoint.findMany({ where: { companyId: session.companyId }, orderBy: { createdAt: "asc" } });
  return rows.map(({ secretEnc, ...r }) => ({ ...r, params: paramsOf(r.params), hasSecret: !!secretEnc }));
}

async function checkAgents(companyId: string, ids: string[]) {
  const n = await prisma.agent.count({ where: { companyId, id: { in: ids } } });
  if (n !== new Set(ids).size) throw new NotFoundError("Agente não encontrado");
}

export async function createEndpoint(session: Session, input: unknown) {
  requireAdmin(session);
  const data = endpointSchema.parse(input);
  await checkAgents(session.companyId, data.agentIds);
  const exists = await prisma.apiEndpoint.findFirst({ where: { companyId: session.companyId, toolName: data.toolName } });
  if (exists) throw new z.ZodError([{ code: "custom", path: ["toolName"], message: "já existe uma integração com esse nome", input: data.toolName }]);
  const { secret, ...rest } = data;
  return prisma.apiEndpoint.create({
    data: {
      ...rest,
      companyId: session.companyId,
      bodyTemplate: rest.bodyTemplate || null,
      authHeader: rest.authType === "api_key" ? rest.authHeader || "X-API-Key" : null,
      jsonPath: rest.jsonPath || null,
      secretEnc: rest.authType !== "none" && secret ? encryptSecret(secret) : null,
    },
  });
}

export async function updateEndpoint(session: Session, id: string, input: unknown) {
  requireAdmin(session);
  const data = z.object({ active: z.boolean().optional(), agentIds: z.array(z.string()).optional() }).parse(input);
  if (data.agentIds) await checkAgents(session.companyId, data.agentIds);
  const res = await prisma.apiEndpoint.updateMany({ where: { id, companyId: session.companyId }, data });
  if (!res.count) throw new NotFoundError("Integração não encontrada");
}

export async function deleteEndpoint(session: Session, id: string) {
  requireAdmin(session);
  const res = await prisma.apiEndpoint.deleteMany({ where: { id, companyId: session.companyId } });
  if (!res.count) throw new NotFoundError("Integração não encontrada");
}

/** Botão "Testar" do painel: chama o endpoint de verdade com valores de exemplo. */
export async function testEndpoint(session: Session, id: string, input: unknown) {
  requireAdmin(session);
  const ep = await prisma.apiEndpoint.findFirst({ where: { id, companyId: session.companyId } });
  if (!ep) throw new NotFoundError("Integração não encontrada");
  const args = z.record(z.string(), z.string().max(200)).parse(input ?? {});
  const started = Date.now();
  try {
    await assertPublicUrl(ep.url.replace(/\{\{[^}]+\}\}/g, "x"));
    const res = await callEndpoint(ep, args);
    return { ...res, ms: Date.now() - started };
  } catch (err) {
    if (err instanceof EndpointBlockedError) return { ok: false, status: 0, data: null, error: err.message, attempts: 0, ms: Date.now() - started };
    throw err;
  }
}
