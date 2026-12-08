// Workers dentro do próprio servidor Next.js:
//  - fila de envio do WhatsApp (OUTBOX_WORKER, ligado por padrão): um envio por vez por número e
//    intervalo entre pessoas diferentes. A trava fica no banco, então várias instâncias não enviam juntas;
//  - follow-up (FOLLOWUP_WORKER=true). Cada item é reivindicado com updateMany, então dá para ter
//    também um cron externo (/api/cron/followups) sem enviar duas vezes.

function loop(name: string, everyMs: number, work: () => Promise<unknown>) {
  let running = false;
  const tick = async () => {
    if (running) return; // uma rodada por vez neste processo
    running = true;
    try {
      await work();
    } catch (err) {
      const { logEvent } = await import("./lib/logs");
      const { errorMessage } = await import("./lib/util");
      await logEvent({ level: "error", source: `${name}:worker`, message: errorMessage(err) }).catch(() => undefined);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref?.();
  console.log(`[${name}] worker ligado (a cada ${everyMs / 1000}s)`);
}

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  if (process.env.OUTBOX_WORKER !== "false" && process.env.OUTBOX !== "false") {
    const { processOutbox } = await import("./lib/services/outbox");
    loop("envio", Number(process.env.OUTBOX_POLL_MS ?? 2000), async () => {
      const run = await processOutbox();
      if (run.sent || run.failed || run.retried) console.log("[envio]", run);
    });
  }

  if (process.env.FOLLOWUP_WORKER === "true") {
    const { processDueFollowUps } = await import("./lib/services/followup");
    loop("follow-up", Number(process.env.FOLLOWUP_INTERVAL_SECONDS ?? 30) * 1000, async () => {
      if (process.env.WHATSAPP_PAUSED === "true") return; // pausado: nem gera follow-up
      const run = await processDueFollowUps({ limit: 50 });
      if (run.sent || run.closed || run.failed) console.log("[follow-up]", run);
    });
  }
}
