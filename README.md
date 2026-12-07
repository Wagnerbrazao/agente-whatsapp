# Plataforma de agentes de IA para atendimento e vendas

MVP de uma plataforma multiempresa de agentes que atendem pelo WhatsApp, consultam dados reais da
unidade e executam ações (lead, agenda, encaminhamento). Feita para **negócios de serviço com
agendamento** que querem vender mais pelo WhatsApp. Primeiro caso: **DryWash** (lavagem automotiva,
dados fictícios) com um time de quatro agentes: **Bia** (recepção), **Lídia** (vendas), **Rafa**
(follow-up) e **Nina** (pós-venda).

- **Time de agentes:** cada agente tem um papel; a conversa passa entre eles conforme o que o
  cliente precisa, num número só. O atendente humano entra pelo encaminhamento.
- **Funil com qualificação:** todo contato vira lead; os agentes registram as respostas de
  qualificação e o backend calcula pontuação e etapa pelos sinais de compra.
- **Follow-up automático:** quem parou de responder recebe uma régua de retomada que respeita a
  janela de 24h do WhatsApp, o horário de silêncio e o pedido de "PARAR".
- **Encaminhamento com resumo:** o atendente recebe o resumo da situação, o próximo passo e os
  fatos do sistema, sem precisar ler a conversa inteira.
- Painel: time, simulador, conversas, encaminhamentos, funil, agendamentos, follow-up, resultados, ações e erros.
- **Domínio e marca** (`/dominio`): a empresa usa o painel no domínio dela (CNAME para o servidor,
  verificação de DNS no painel, HTTPS automático pelo Caddy), com nome e cor próprios; o login nesse
  domínio aceita só usuários da empresa.
- **Integrações** (`/integracoes`): cadastre um endpoint do sistema do cliente (pedidos, CRM, ERP) com
  "Quando deve ser usado", URL com variáveis `{{numero}}`, autenticação (bearer, chave, básica; segredo
  cifrado), JSONPath, tempo limite e novas tentativas. Vira uma ação dos agentes escolhidos; botão
  Testar no painel. Só https pública (bloqueia rede interna).
- **Controle de qualidade** (`/qualidade`): casos de teste (mensagem + o que é esperado: ação chamada,
  ação proibida, encaminhamento, texto) rodados contra o time no modo simulador. Vem com os 6 casos
  padrão: caminho feliz, fora do escopo, pede humano, reclamação, dado inválido e manipulação.
- **Resultados** (`/resultados`): % de contatos que agendaram, valor agendado, tempo até a 1ª resposta,
  follow-ups respondidos, encaminhamentos, números por agente, motivos de perda e falhas de envio (7, 30 ou 90 dias,
  só conversas reais).
- WhatsApp: Evolution API (número de teste) e WhatsApp Cloud API oficial (Meta), com origem validada
  e idempotência.
- IA: o modelo entende e conversa; **as regras ficam no backend** (preço, disponibilidade,
  confirmação, permissões, escopo de empresa e unidade).

## Como rodar

Pré-requisitos: Node 22+ e Docker.

```bash
npm install
cp .env.example .env          # ajuste SESSION_SECRET e EVOLUTION_WEBHOOK_TOKEN (valores aleatórios)
npm run setup                 # sobe o Postgres (porta 5460), aplica migrações e carrega os dados fictícios
npm run dev                   # http://localhost:3100
```

## Colocar na VPS

Tudo roda em Docker: Postgres, WAHA e o app (painel, API e os workers de envio e follow-up).
As portas ficam presas em `127.0.0.1`; o acesso de fora passa por um proxy reverso com HTTPS
(o cookie de login é `Secure` em produção, então sem HTTPS o login não funciona).

```bash
git clone <url-do-repositorio> agente && cd agente
cp .env.example .env
# no .env: SESSION_SECRET, CRON_SECRET, WAHA_API_KEY, WAHA_DASHBOARD_PASSWORD e WAHA_WEBHOOK_TOKEN
# com valores aleatórios (ex.: openssl rand -hex 24), WHATSAPP_PROVIDER="waha" e a chave do modelo
# (GEMINI_API_KEY, OPENAI_API_KEY ou ANTHROPIC_API_KEY)
npm run prod:up               # ou: docker compose --profile app --profile waha up -d --build
docker compose exec app npx tsx prisma/seed.ts          # só na primeira vez: dados de exemplo e usuários
docker compose exec app npx tsx scripts/waha-setup.ts   # registra o número e a sessão do WhatsApp
```

O app aplica as migrações sozinho ao subir. Dentro do Docker, `DATABASE_URL`, `WAHA_API_URL` e
`WAHA_WEBHOOK_URL` já apontam para os outros containers (ver `docker-compose.yml`).

Proxy reverso com Caddy (HTTPS automático, inclusive para os domínios próprios dos clientes), em
`/etc/caddy/Caddyfile`. No `.env`, `APP_PUBLIC_HOST="app.seudominio.com.br"` e `APP_PUBLIC_IP` com o IP da VPS:

```
{
  on_demand_tls {
    ask http://127.0.0.1:3100/api/domains/allow
  }
}

app.seudominio.com.br {
  reverse_proxy 127.0.0.1:3100
}

# domínios dos clientes (painel.cliente.com.br): certificado emitido na primeira visita,
# só se o domínio estiver cadastrado e verificado no painel
https:// {
  tls {
    on_demand
  }
  reverse_proxy 127.0.0.1:3100
}
```

Depois, troque as senhas dos usuários de exemplo (`docker compose exec app npx tsx scripts/set-password.ts admin@drywash.local "nova-senha"`, idem para `atendente@drywash.local`) e leia o QR
em `https://painel.seudominio.com.br/whatsapp`. Atualizar: `git pull && npm run prod:up`.

Login: `admin@drywash.local` / `drywash123`. Outras contas: `atendente@drywash.local` / `drywash123`
e `admin@bichofeliz.local` / `bicho123` (segunda empresa, para testar isolamento).

### Modelo de linguagem

Configurável no `.env` (`LLM_PROVIDER`) e por agente no painel:

| Valor | Uso |
|---|---|
| `auto` | Anthropic se houver `ANTHROPIC_API_KEY`, senão OpenAI se houver `OPENAI_API_KEY`, senão `demo` |
| `anthropic` | Claude (`ANTHROPIC_MODEL`, padrão `claude-opus-5-5`; `ANTHROPIC_EFFORT`, padrão `low`), com fallback do servidor em caso de recusa (`ANTHROPIC_FALLBACKS`) |
| `openai` | OpenAI Chat Completions com function calling (`OPENAI_MODEL`) |
| `demo` | Provedor determinístico, sem chave. Passa pelas mesmas ferramentas e regras; serve para testar o fluxo, **não para produção** |

As chaves ficam só no servidor. Para Anthropic: `ant auth login` ou `ANTHROPIC_API_KEY` no `.env`.

## Simulador

`/simulador` usa o mesmo caminho do WhatsApp (ingestão idempotente → time de agentes → ações →
funil → follow-up), sem enviar nada para fora; as conversas ficam marcadas como teste. Começa pelo
agente de entrada (Bia) e o cabeçalho mostra quem do time está com a conversa. Tem botões de
cenário (time recepção → vendas, fluxo completo, pós-venda, opt-out, preço indisponível, unidade
sem integração, política, fora do escopo, manipulação, pedido de humano), "Reenviar última", que
repete o mesmo id de mensagem como um reenvio de webhook, e "Disparar follow-up", que antecipa o
próximo passo da régua daquela conversa.

Para simular a **agenda fora do ar**, mude a integração da unidade em `/unidades`:
`Online` (confirma na hora), `Fora do ar` (falha) ou `Sem integração` (vira solicitação pendente).

## WhatsApp

### WAHA (número de teste, canal em uso)

Motor WEBJS: um Chromium rodando o WhatsApp Web de verdade. É o canal ativo (`WHATSAPP_PROVIDER="waha"`).

```bash
npm run waha:up        # sobe a WAHA em http://localhost:3101 (painel: /dashboard, usuário admin)
npm run waha:setup     # cadastra o canal no painel, cria a sessão com webhook e salva waha-qr.png
npm run waha:setup -- 5562999999999   # alternativa: código de pareamento em vez de QR
```

**Ritmo humano** ([humanize.ts](src/lib/channels/humanize.ts)): o agente espera o cliente terminar de mandar mensagens seguidas (4 s), "lê" a mensagem, mostra "digitando..." no tempo de quem digita no celular (55 ms por caractere, 1,5 a 9 s, com variação) e quebra respostas longas em até 4 balões curtos, com pausas entre eles. Mensagens de atendente humano saem como foram escritas. Robôs da Meta (Meta AI / "Meta Business Agent") são ignorados, e a trava anti-loop pausa o agente se ele responder mais de 10 vezes em 2 minutos.

**Fila de envio** ([outbox.ts](src/lib/services/outbox.ts)): toda resposta pela WAHA/Evolution entra numa fila no banco, processada por um worker (`OUTBOX_POLL_MS`, ligado no `instrumentation.ts`). Por número: nunca dois envios ao mesmo tempo (trava no banco, vale com várias instâncias), uma pessoa por vez com `OUTBOX_GAP_SECONDS` (45 s) entre pessoas diferentes, ordem de chegada e até 3 tentativas (novas tentativas em 10 s e 1 min). Se o cliente escreve de novo enquanto a resposta anterior do agente ainda está na fila, ela é descartada e o agente responde tudo de uma vez (o modelo vê o rascunho marcado como "não enviado"). O painel mostra "na fila de envio" ou "não enviada" na mensagem e o tamanho da fila na página WhatsApp.

O webhook (`/api/webhooks/waha`) exige o cabeçalho `x-webhook-token` (`WAHA_WEBHOOK_TOKEN`) e uma sessão
cadastrada. Cada resposta segue o ritmo recomendado pela WAHA contra bloqueio: marca como lida, mostra
"digitando..." proporcional ao texto e só então envia. A resposta vai para o mesmo chat (inclusive `@lid`).
O Gemini (`GEMINI_API_KEY`) também é aceito como provedor de LLM.

### Evolution API (número de teste)

```bash
npm run whatsapp:up       # sobe a Evolution API v2.3.8 em http://localhost:8085 (banco no mesmo Postgres)
npm run whatsapp:setup    # cria a instância, registra o webhook com token e salva evolution-qr.png
```

Abra `evolution-qr.png` e leia com o WhatsApp do número de teste (Aparelhos conectados → Conectar
aparelho). O arquivo permite parear um aparelho: não compartilhe (já está no `.gitignore`). Depois
disso, mensagens para o número chegam em `POST /api/webhooks/evolution?token=...` e a Lídia responde.

Origem: a Evolution não assina os eventos, então o webhook exige o token secreto
(`EVOLUTION_WEBHOOK_TOKEN`, comparação em tempo constante) e uma instância cadastrada em
`ChannelAccount`. Mensagens do próprio número, de grupos e de status são ignoradas.

### WhatsApp Cloud API oficial (Meta)

Preencha `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_ACCESS_TOKEN` e `META_PHONE_NUMBER_ID`, rode
`npm run db:seed` e configure no app da Meta o webhook `https://<seu-túnel>/api/webhooks/meta`
(campo `messages`). O GET responde a verificação, e o POST exige `X-Hub-Signature-256` válido.

## Time de agentes

| Agente | Papel | O que faz | Ações |
|---|---|---|---|
| Bia | Recepção | Primeiro contato, dúvidas simples, qualificação; passa para vendas ou pós-venda | unidades, preços, qualificar, documentos, passar para colega, humano |
| Lídia | Vendas | Horários, proposta, confirmação e reserva | todas |
| Rafa | Follow-up | Escreve as mensagens de retomada da régua | preços, qualificar, passar para colega, humano |
| Nina | Pós-venda | Remarcar, cancelar, garantia, avaliação | unidades, agenda, documentos, passar para colega, humano |

- A conversa começa no **agente de entrada** do número (configurável em `/agentes`). Para passar
  a vez, o agente chama `transferir_para_agente`: o backend confere se o colega é da mesma empresa e
  está ativo, troca o dono da conversa, registra a passagem e o colega responde **na mesma hora**
  (o cliente recebe uma resposta só). Passagens em sequência têm limite (2 por mensagem); acima
  disso a conversa vai para um humano.
- Cada agente vê as respostas de texto dos colegas e uma nota de cada passagem, mas não as
  ferramentas deles (cada um consulta o sistema de novo, com as próprias permissões).
- O roteiro do time (nome, papel e "quando passar para este agente") entra no prompt de quem pode
  transferir. Novos agentes são criados a partir de um papel (instruções e ações prontas).

## Funil e qualificação

- Todo contato vira lead na primeira mensagem (`Novo contato`). Etapas padrão: Novo contato →
  Qualificado → Proposta enviada → Agendado (ganho) / Perdido.
- A empresa define as perguntas de qualificação em `/funil` (DryWash: veículo, objetivo, quando,
  frequência). Os agentes perguntam ao longo da conversa e registram com `qualificar_lead`.
- **O backend decide a etapa e a pontuação**, não o modelo: cada resposta vale 10 (até 40),
  consultou preço +15, viu horários +20, recebeu proposta +15; agendado = 100. Viu horários ou
  passou de 30 pontos → Qualificado; proposta → Proposta enviada; agendamento confirmado ou
  pendente → Agendado. A automação só avança; o painel move em qualquer direção.
- `marcar_perda` registra o motivo quando o cliente desiste (achou caro, comprou com outro).

## Follow-up automático

- Depois de cada resposta do agente, a régua da empresa agenda a próxima tentativa. Se o cliente
  responder, as pendentes são canceladas. Régua da DryWash: 2h → 23h (ainda na janela) → 48h
  (template) → depois de mais 24h sem resposta, o lead vai para "Perdido: sem resposta".
- **Janela de 24h do WhatsApp:** contada da última mensagem do cliente. Dentro dela, o agente de
  follow-up escreve uma mensagem curta a partir do objetivo do passo e do lead. Fora dela, só
  template: a API oficial envia o template aprovado (`templateName`, parâmetros nome e interesse);
  a Evolution envia o texto do template. Sem template, o passo é pulado.
- Não envia para quem pediu para parar (PARAR, SAIR, "não quero receber" → resposta de confirmação
  do backend, sem passar pelo modelo), conversa com atendente, lead ganho ou perdido, e respeita o
  horário de silêncio (padrão 21h–8h; o envio é adiado para o fim do silêncio).
- A fila fica no banco (`FollowUp`) e cada item é reivindicado com `updateMany`, então não há envio
  duplicado. Quem processa: o worker interno (`FOLLOWUP_WORKER=true`, a cada
  `FOLLOWUP_INTERVAL_SECONDS`) ou um cron externo em `POST /api/cron/followups` com
  `Authorization: Bearer $CRON_SECRET`. Configuração e histórico em `/follow-up`.

## Encaminhamento com resumo

`transferir_para_humano` exige `motivo`, `resumo` e `proximo_passo`. O backend junta isso aos fatos
que ele mesmo sabe: cliente, telefone, interesse, unidade, etapa, pontuação, valor, respostas de
qualificação, agendamentos, ações já feitas e a última mensagem do cliente. Em falha técnica (o
modelo caiu), o resumo leva só os fatos. Aparece em `/encaminhamentos` e no topo da conversa.

## Testes

```bash
npm test          # 41 testes de integração no banco agente_test (Postgres do docker-compose)
npm run validar   # com o npm run dev rodando: 10 cenários contra o servidor ao vivo
npm run demo      # imprime o fluxo completo com as ações executadas
```

Cobertura: fluxo completo; preço indisponível; agenda fora do ar (na consulta e na confirmação);
unidade sem integração (pendente); documentos (RAG); fora do escopo; manipulação; webhook sem
token, com instância desconhecida, duplicado (3x) e reenvio da confirmação; assinatura da Meta;
transferência para humano com pausa e devolução; humano que assume no meio do turno; confirmação
no mesmo turno bloqueada pelo backend; ação não habilitada; falha do modelo; acesso a unidade,
serviço, documento, proposta, conversa e agente de outra empresa.

Time, funil e follow-up: recepção passa para vendas, que agenda na mesma conversa; histórico só
cresce no fim e o prompt de cada agente não muda entre turnos; passagem para agente de outra
empresa negada; limite de passagens; lead criado na primeira mensagem, pontuação e etapa pelos
sinais; perda com motivo e movimento manual; follow-up agendado e cancelado quando o cliente
responde; régua completa (texto livre → template fora da janela → perdido) sem reenvio; horário de
silêncio; opt-out; sem follow-up com humano ou lead agendado; resumo do encaminhamento (com e sem
o modelo); rotas novas com escopo de empresa e papel.

## Como funciona

```
WhatsApp (Evolution / Meta) ─┐
Simulador do painel ─────────┼─► receiveInbound()  ── InboundEvent único (provider, externalId) → reenvio descartado
                             │        │
                             │        ▼
                             │   runAgentTurn()  (fila por conversa; não roda se a conversa está com humano)
                             │        │  prompt = instruções da empresa + regras fixas da plataforma + contexto
                             │        ▼
                             │   LLM (Anthropic | OpenAI | demo) ──► escolhe ferramentas autorizadas
                             │        │
                             │        ▼
                             │   executeTool(): permissão da agente → validação zod → escopo empresa/unidade
                             │        │        → regra de negócio → ActionLog
                             │        ▼
                             └── resposta pelo canal (deliver) + registros no painel
```

Regras que ficam no backend, e não no prompt:

- **Escopo:** toda consulta filtra por `companyId` e pelas unidades da agente. Um id de outra empresa
  recebe "não encontrado", e a tentativa fica registrada como `DENIED`. No painel, recurso de outra
  empresa = 404.
- **Preço:** só vem de `ServicePrice`. Preço `null` = indisponível; a ferramenta devolve isso e a agente
  oferece um atendente.
- **Confirmação:** `preparar_agendamento` cria uma proposta (não reserva). `confirmar_agendamento` só
  aceita se houver mensagem do cliente **depois** da proposta, se ela tiver menos de 30 min e se for da
  mesma conversa.
- **Reserva:** a agente só diz "confirmado" se o adaptador da agenda retornar `CONFIRMED`. Agenda fora
  do ar = `FAILED` + oferta de humano. Sem integração = `PENDING` (a unidade confirma).
- **Idempotência:** mensagem (InboundEvent único), reserva (`idempotencyKey` = proposta) e lead (um
  por contato).
- **Humano:** `transferir_para_humano`, ou o atendente assumir, pausa a agente (`WAITING_HUMAN` /
  `HUMAN`) e cancela os follow-ups. Só volta quando o atendente devolve.
- **Histórico estável:** o prompt de sistema de cada agente não leva nada que mude a cada turno.
  Data, hora, unidade escolhida e nome do perfil são gravados na mensagem do cliente quando ela
  chega (linha `[contexto]`), e o que volta para o provedor (argumentos de ferramentas, blocos
  originais) é guardado como texto JSON para voltar byte a byte igual. Assim o histórico só cresce
  no fim: o cache de prompt funciona e o raciocínio do Claude ("preserved thinking") continua
  válido. Quando a conversa muda de agente, o raciocínio anterior deixa de valer e a chamada usa
  `drop_block` para descartá-lo em vez de falhar.

## Estrutura

```
prisma/schema.prisma, migrations/     modelo multiempresa + índice FTS em português
prisma/seed-data.ts                   DryWash (3 unidades, 4 serviços, time de 4 agentes, régua, documentos) + Bicho Feliz
src/lib/agent/                        prompt, contexto por mensagem, runtime (loop e passagem entre agentes) e tools
src/lib/services/pipeline.ts          funil: lead, sinais, pontuação, etapas
src/lib/services/followup.ts          régua de follow-up, janela de 24h, silêncio, opt-out
src/lib/services/growth.ts            painel do time, funil e régua
src/instrumentation.ts                worker de follow-up (FOLLOWUP_WORKER=true)
src/lib/llm/                          provedores anthropic, openai e demo
src/lib/integrations/scheduling.ts    adaptador da agenda da unidade (ONLINE/OFFLINE/NOT_INTEGRATED)
src/lib/channels/                     Evolution, Meta Cloud API e envio
src/lib/services/                     ingestão, encaminhamento, documentos e consultas do painel
src/app/                              painel (Next.js App Router) e rotas de API/webhooks
tests/                                testes de integração (Vitest + Postgres)
```

## O que ainda depende de credenciais ou integração

| Item | Situação |
|---|---|
| WhatsApp (WAHA) | Em uso com número de teste conectado; testado de ponta a ponta com mensagens reais |
| WhatsApp (Evolution) | Implementado e testado; desativado em favor da WAHA |
| WhatsApp Cloud API (Meta) | Implementado e testado com assinatura simulada. Faltam app Meta, tokens e um túnel HTTPS público |
| LLM real | Anthropic, OpenAI e Gemini implementados; Gemini em uso no teste. Sem chave roda o `demo` |
| Agenda da unidade | Simulada no próprio banco, com os três modos. Para um sistema real, implementar `SchedulingAdapter` (HTTP) |
| CRM | Funil no banco da plataforma. Exportar ou sincronizar com um CRM externo fica para depois |
| Templates do WhatsApp | O follow-up fora da janela de 24h pela API oficial precisa de um template aprovado na Meta (`retomada_agendamento` na régua da DryWash, com {{1}} = nome e {{2}} = interesse) |

## Limitações conhecidas (próximos passos)

- A fila por conversa é em memória (uma instância). Para rodar várias instâncias: Redis/BullMQ ou
  advisory lock no Postgres.
- O isolamento é aplicado na aplicação. Dá para reforçar com RLS no Postgres.
- A busca em documentos é textual (FTS em português, sem acento). Embeddings com pgvector podem
  entrar mantendo `searchDocuments()`.
- O worker de follow-up roda dentro do servidor; com várias instâncias, use só o cron externo.
- Sem teste A/B da régua (próximo passo sugerido:
  grupo de controle sem follow-up para medir o ganho real).
- O provedor `demo` imita o time com regras simples; a qualidade real das passagens, da
  qualificação e dos follow-ups depende do modelo (Anthropic/OpenAI) e ainda não foi medida.
- Áudio e imagem viram um aviso de "só texto".
- Sem tela de gestão de usuários e sem rate limit no webhook.
