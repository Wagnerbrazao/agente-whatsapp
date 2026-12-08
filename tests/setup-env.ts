// Roda antes de cada arquivo: aponta para o banco de teste e fixa o ambiente.
try {
  process.loadEnvFile(".env");
} catch {
  /* sem .env: usa variáveis do ambiente */
}
process.env.DATABASE_URL =
  process.env.DATABASE_URL_TEST ?? "postgresql://agente:agente@localhost:5460/agente_test?schema=public";
process.env.WEBHOOK_SYNC = "true";
process.env.LLM_PROVIDER = "demo";
process.env.SESSION_SECRET = "segredo-de-teste-com-mais-de-32-caracteres";
process.env.EVOLUTION_WEBHOOK_TOKEN = "token-webhook-teste";
process.env.EVOLUTION_INSTANCE = "drywash-teste";
process.env.WHATSAPP_PROVIDER = "evolution"; // os testes de webhook usam o canal Evolution do seed
process.env.WAHA_API_URL = "http://127.0.0.1:9";
process.env.HUMANIZE = "false"; // sem esperas de digitação nos testes
process.env.HUMANIZE_DEBOUNCE_MS = "0";
process.env.OUTBOX = "false"; // envio direto nos testes de webhook; a fila tem testes próprios
process.env.META_APP_SECRET = "segredo-meta-teste";
process.env.META_PHONE_NUMBER_ID = "1234567890";
process.env.EVOLUTION_API_URL = "http://127.0.0.1:9"; // envio real falha rápido se for chamado
process.env.WHATSAPP_PAUSED = "false"; // a pausa do .env local não vale nos testes
