// Utilitários das rotas de API: sessão obrigatória e respostas de erro padronizadas.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionFromRequest, type Session } from "./auth";
import { NotFoundError } from "./services/handoff";
import { ForbiddenError } from "./services/panel";
import { errorMessage } from "./util";

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

type Handler<C> = (req: Request, session: Session, ctx: C) => Promise<Response>;

export function withSession<C>(handler: Handler<C>) {
  return async (req: Request, ctx: C) => {
    const session = getSessionFromRequest(req);
    if (!session) return json({ error: "não autenticado" }, 401);
    try {
      return await handler(req, session, ctx);
    } catch (err) {
      if (err instanceof NotFoundError) return json({ error: err.message }, 404);
      if (err instanceof ForbiddenError) return json({ error: err.message }, 403);
      if (err instanceof z.ZodError) return json({ error: "dados inválidos", issues: err.issues }, 422);
      console.error(err);
      return json({ error: errorMessage(err) }, 500);
    }
  };
}

export type IdParams = { params: Promise<{ id: string }> };
