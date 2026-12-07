import { redirect } from "next/navigation";
import { AgentAvatar } from "@/components/AgentAvatar";
import { LoginForm } from "@/components/LoginForm";
import { getSession } from "@/lib/session";

const TEAM = [
  { name: "Recepção", role: "RECEPCAO", job: "atende na hora e entende o que o cliente quer" },
  { name: "Vendas", role: "VENDAS", job: "mostra preço, horários e fecha a reserva" },
  { name: "Follow-up", role: "FOLLOWUP", job: "retoma quem parou de responder" },
  { name: "Pós-venda", role: "POS_VENDA", job: "remarca, cancela e cuida da garantia" },
];

export default async function LoginPage() {
  if (await getSession()) redirect("/");
  return (
    <div className="login-wrap">
      <aside className="login-art">
        <div className="row" style={{ gap: 10, fontFamily: "var(--display)", fontWeight: 800, fontSize: 19 }}>
          Agentes<span style={{ color: "#8fa0ff", marginLeft: -8 }}>IA</span>
        </div>
        <div>
          <h2>Um time inteiro atendendo seu WhatsApp, a qualquer hora.</h2>
          <p>Cada agente tem um papel. A conversa passa de um para o outro até virar agendamento, e um humano entra quando precisa.</p>
        </div>
        <div className="login-team">
          {TEAM.map((t) => (
            <div key={t.role} className="member">
              <AgentAvatar name={t.name} role={t.role} size={30} />
              <div>
                <strong>{t.name}</strong> <span>· {t.job}</span>
              </div>
            </div>
          ))}
        </div>
      </aside>
      <div style={{ display: "grid" }}>
        <div className="login">
          <h1>Entrar</h1>
          <p className="sub" style={{ marginBottom: 8 }}>Acesse o painel da sua empresa.</p>
          <LoginForm />
          <p className="small muted" style={{ marginTop: 22 }}>
            Ambiente local: <code>admin@drywash.local</code> / <code>drywash123</code>
          </p>
        </div>
      </div>
    </div>
  );
}
