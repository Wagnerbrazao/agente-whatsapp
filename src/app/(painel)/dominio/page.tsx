import { BrandingForm, VerifyDomainButton } from "@/components/BrandingForm";
import { dt } from "@/components/ui";
import { prisma } from "@/lib/db";
import { publicHost } from "@/lib/services/branding";
import { requireSession } from "@/lib/session";

export default async function DomainPage() {
  const session = await requireSession();
  const company = await prisma.company.findUniqueOrThrow({ where: { id: session.companyId } });
  const host = publicHost();
  const ip = process.env.APP_PUBLIC_IP?.split(",")[0]?.trim();
  const admin = session.role === "ADMIN";
  const sub = company.customDomain?.split(".")[0] ?? "painel";

  return (
    <>
      <h1>Domínio e marca</h1>
      <p className="sub">
        Use o painel no endereço da sua empresa, com o seu nome e a sua cor. Depois de verificado, o domínio recebe HTTPS automático
        e o login nele aceita só usuários da {company.name}.
      </p>

      {admin ? (
        <BrandingForm
          companyName={company.name}
          brandName={company.brandName ?? ""}
          brandColor={company.brandColor ?? ""}
          customDomain={company.customDomain ?? ""}
        />
      ) : (
        <p className="muted">Apenas administradores mudam o domínio e a marca.</p>
      )}

      {company.customDomain && (
        <section className="card" style={{ marginTop: 14 }}>
          <div className="spread" style={{ marginBottom: 8 }}>
            <h2 style={{ margin: 0 }}>{company.customDomain}</h2>
            <span className={`badge ${company.domainVerifiedAt ? "ok" : "warn"}`}>
              {company.domainVerifiedAt ? `Verificado em ${dt(company.domainVerifiedAt)}` : "Aguardando DNS"}
            </span>
          </div>
          <p style={{ marginTop: 0 }}>No painel do seu provedor de domínio (Registro.br, Cloudflare, GoDaddy…), crie um destes registros:</p>
          <table style={{ marginBottom: 14 }}>
            <thead><tr><th>Tipo</th><th>Nome</th><th>Valor</th></tr></thead>
            <tbody>
              <tr><td>CNAME (recomendado)</td><td><code>{sub}</code></td><td><code>{host ?? "defina APP_PUBLIC_HOST no servidor"}</code></td></tr>
              {ip && <tr><td>A</td><td><code>{sub}</code></td><td><code>{ip}</code></td></tr>}
            </tbody>
          </table>
          <p className="small muted" style={{ marginTop: 0 }}>Na Cloudflare, deixe o proxy desligado (nuvem cinza) para o certificado ser emitido.</p>
          {admin && <VerifyDomainButton />}
        </section>
      )}
    </>
  );
}
