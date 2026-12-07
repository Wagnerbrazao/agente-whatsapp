import { json, withSession } from "@/lib/api";
import { triggerFollowUpNow } from "@/lib/services/followup";
import { returnToAgent } from "@/lib/services/handoff";
import { assume, closeConversation, getConversationDetail, replyAsHuman } from "@/lib/services/panel";

type Params = { params: Promise<{ id: string; action: string }> };

export const POST = withSession<Params>(async (req, session, { params }) => {
  const { id, action } = await params;
  switch (action) {
    case "assume":
      await assume(session, id);
      break;
    case "return":
      await getConversationDetail(session, id); // garante escopo
      await returnToAgent({ companyId: session.companyId, conversationId: id });
      break;
    case "reply": {
      const body = (await req.json()) as { text?: string };
      await replyAsHuman(session, id, String(body.text ?? ""));
      break;
    }
    case "followup": {
      // Antecipa o próximo follow-up desta conversa (demonstração e teste da régua)
      await getConversationDetail(session, id); // garante escopo
      const run = await triggerFollowUpNow(session.companyId, id);
      return run ? json(run) : json({ error: "Nenhum follow-up agendado nesta conversa" }, 409);
    }
    case "close":
      await closeConversation(session, id);
      break;
    default:
      return json({ error: "ação desconhecida" }, 404);
  }
  return json({ ok: true });
});
