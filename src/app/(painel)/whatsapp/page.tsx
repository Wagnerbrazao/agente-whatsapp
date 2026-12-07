import { WhatsappConnect } from "@/components/WhatsappConnect";
import { requireSession } from "@/lib/session";

export default async function WhatsappPage() {
  const session = await requireSession();
  return (
    <>
      <h1>WhatsApp</h1>
      <p className="muted">Conexão do número de teste pela WAHA (WhatsApp Web em um navegador real).</p>
      <WhatsappConnect isAdmin={session.role === "ADMIN"} />
    </>
  );
}
