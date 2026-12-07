// Domínio personalizado e marca (white-label).
//
// A empresa aponta um domínio dela (ex.: painel.drywash.com.br) para o servidor com um CNAME para
// APP_PUBLIC_HOST (ou um registro A para o IP dele). O painel verifica o DNS; só domínio verificado:
//  - recebe certificado HTTPS automático (o Caddy pergunta em /api/domains/allow antes de emitir);
//  - mostra o nome e a cor da empresa no login e no painel;
//  - aceita login apenas de usuários daquela empresa.

import { resolve4, resolveCname } from "node:dns/promises";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import type { Session } from "../auth";
import { prisma } from "../db";
import { now } from "../time";
import { NotFoundError } from "./handoff";
import { requireAdmin } from "./panel";

const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeHost(value: string | null | undefined): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
}

export const brandingSchema = z.object({
  brandName: z.string().trim().max(60).nullable().optional(),
  brandColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "use uma cor no formato #2a43d9")
    .nullable()
    .optional(),
  customDomain: z
    .string()
    .nullable()
    .optional()
    .transform((v) => (v ? normalizeHost(v) : null))
    .refine((v) => v === null || HOST_RE.test(v), "domínio inválido (ex.: painel.suaempresa.com.br)"),
});

export function publicHost() {
  return normalizeHost(process.env.APP_PUBLIC_HOST) || null;
}

export async function updateBranding(session: Session, input: unknown) {
  requireAdmin(session);
  const data = brandingSchema.parse(input);
  const current = await prisma.company.findUniqueOrThrow({ where: { id: session.companyId } });
  if (data.customDomain && data.customDomain === publicHost()) {
    throw new z.ZodError([{ code: "custom", path: ["customDomain"], message: "esse é o endereço principal do servidor", input: data.customDomain }]);
  }
  const domainChanged = data.customDomain !== undefined && data.customDomain !== current.customDomain;
  try {
    await prisma.company.update({
      where: { id: session.companyId },
      data: {
        ...(data.brandName !== undefined ? { brandName: data.brandName || null } : {}),
        ...(data.brandColor !== undefined ? { brandColor: data.brandColor || null } : {}),
        ...(domainChanged ? { customDomain: data.customDomain, domainVerifiedAt: null } : {}),
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new z.ZodError([{ code: "custom", path: ["customDomain"], message: "domínio já usado por outra empresa", input: data.customDomain }]);
    }
    throw err;
  }
}

export interface DomainCheck {
  ok: boolean;
  domain: string;
  expected: { cname: string | null; ips: string[] };
  found: { cname: string[]; ips: string[] };
  message: string;
}

type Resolver = { cname: (h: string) => Promise<string[]>; a: (h: string) => Promise<string[]> };
const dnsResolver: Resolver = {
  cname: (h) => resolveCname(h).catch(() => []),
  a: (h) => resolve4(h).catch(() => []),
};

/** Confere se o domínio aponta para o servidor (CNAME para APP_PUBLIC_HOST ou mesmo IP). */
export async function checkDomain(domain: string, dns: Resolver = dnsResolver): Promise<DomainCheck> {
  const host = publicHost();
  const ipEnv = (process.env.APP_PUBLIC_IP ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const expectedIps = [...new Set([...ipEnv, ...(host ? await dns.a(host) : [])])];
  const [cname, ips] = await Promise.all([dns.cname(domain), dns.a(domain)]);
  const cnameOk = !!host && cname.map(normalizeHost).includes(host);
  const ipOk = ips.some((ip) => expectedIps.includes(ip));
  const ok = cnameOk || ipOk;
  let message: string;
  if (ok) message = "DNS correto: o domínio aponta para o servidor.";
  else if (!host && !expectedIps.length) message = "Configure APP_PUBLIC_HOST (ou APP_PUBLIC_IP) no servidor para verificar domínios.";
  else if (!cname.length && !ips.length) message = "Nenhum registro encontrado ainda. A propagação do DNS pode levar alguns minutos.";
  else message = "O domínio existe, mas aponta para outro lugar. Confira o registro.";
  return { ok, domain, expected: { cname: host, ips: expectedIps }, found: { cname, ips }, message };
}

export async function verifyDomain(session: Session): Promise<DomainCheck> {
  requireAdmin(session);
  const company = await prisma.company.findUniqueOrThrow({ where: { id: session.companyId } });
  if (!company.customDomain) throw new NotFoundError("Cadastre um domínio primeiro");
  const res = await checkDomain(company.customDomain);
  await prisma.company.update({ where: { id: company.id }, data: { domainVerifiedAt: res.ok ? now() : null } });
  return res;
}

/** Empresa dona de um domínio verificado (login e marca no painel). */
export async function companyByHost(hostHeader: string | null | undefined) {
  const host = normalizeHost(hostHeader);
  if (!host || host === publicHost()) return null;
  return prisma.company.findFirst({ where: { customDomain: host, domainVerifiedAt: { not: null } } });
}

/** Pergunta do Caddy antes de emitir certificado: só o domínio principal e os verificados. */
export async function isAllowedDomain(domain: string | null) {
  const host = normalizeHost(domain);
  if (!host) return false;
  if (host === publicHost()) return true;
  return (await prisma.company.count({ where: { customDomain: host, domainVerifiedAt: { not: null } } })) > 0;
}
