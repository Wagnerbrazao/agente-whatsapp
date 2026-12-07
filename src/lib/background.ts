import { after } from "next/server";

/** Processa depois de responder ao webhook (o provedor espera 200 rápido). */
export function runInBackground(task: () => Promise<unknown>): Promise<unknown> | void {
  if (process.env.WEBHOOK_SYNC === "true") return task();
  try {
    after(task);
  } catch {
    void task().catch((err) => console.error("[background]", err));
  }
}
