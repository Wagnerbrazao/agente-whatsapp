"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const GROUPS: Array<{ title: string; links: Array<[string, string]> }> = [
  {
    title: "Atendimento",
    links: [
      ["/", "Visão geral"],
      ["/conversas", "Conversas"],
      ["/encaminhamentos", "Encaminhamentos"],
      ["/simulador", "Simulador"],
    ],
  },
  {
    title: "Vendas",
    links: [
      ["/funil", "Funil de vendas"],
      ["/agendamentos", "Agendamentos"],
      ["/follow-up", "Follow-up"],
      ["/resultados", "Resultados"],
      ["/qualidade", "Controle de qualidade"],
    ],
  },
  {
    title: "Configuração",
    links: [
      ["/agentes", "Time de agentes"],
      ["/whatsapp", "WhatsApp"],
      ["/integracoes", "Integrações"],
      ["/dominio", "Domínio e marca"],
      ["/unidades", "Unidades e preços"],
      ["/documentos", "Documentos"],
      ["/registros", "Ações e erros"],
    ],
  },
];

export function Nav({ badges = {} }: { badges?: Record<string, number> }) {
  const path = usePathname();
  const active = (href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));
  return (
    <>
      {GROUPS.map((g) => (
        <div key={g.title} className="navgroup">
          <div className="navtitle">{g.title}</div>
          {g.links.map(([href, label]) => (
            <Link key={href} href={href} className={active(href) ? "on" : undefined} aria-current={active(href) ? "page" : undefined}>
              <span>{label}</span>
              {badges[href] ? <span className="count">{badges[href]}</span> : null}
            </Link>
          ))}
        </div>
      ))}
    </>
  );
}
