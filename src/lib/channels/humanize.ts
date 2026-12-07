// Ritmo humano no WhatsApp não oficial (Evolution / WAHA).
// Uma pessoa não manda um textão em 1 segundo: ela lê, digita no celular, quebra a resposta em
// balões curtos e faz pausas. Enviar no ritmo de robô é um dos sinais que levam ao bloqueio do número.
//
// Tudo é configurável no .env; HUMANIZE=false desliga (envia um balão só, sem esperas).

function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export function humanizeEnabled(): boolean {
  return process.env.HUMANIZE !== "false";
}

export const timing = {
  /** "lendo" a mensagem do cliente antes de começar a digitar (ms) */
  readMin: () => num("HUMANIZE_READ_MIN_MS", 1200),
  readMax: () => num("HUMANIZE_READ_MAX_MS", 3500),
  /** velocidade de digitação no celular (ms por caractere) */
  msPerChar: () => num("HUMANIZE_MS_PER_CHAR", 55),
  typingMin: () => num("HUMANIZE_TYPING_MIN_MS", 1500),
  typingMax: () => num("HUMANIZE_TYPING_MAX_MS", 9000),
  /** pausa entre um balão e outro (ms) */
  gapMin: () => num("HUMANIZE_GAP_MIN_MS", 700),
  gapMax: () => num("HUMANIZE_GAP_MAX_MS", 1800),
  /** tamanho alvo de cada balão (caracteres) e máximo de balões por resposta */
  bubbleChars: () => num("HUMANIZE_BUBBLE_CHARS", 280),
  maxBubbles: () => num("HUMANIZE_MAX_BUBBLES", 4),
};

/** Valor aleatório no intervalo, para não haver um ritmo fixo (ritmo fixo também é sinal de robô). */
export function jitter(min: number, max: number, rand: () => number = Math.random): number {
  return Math.round(min + (max - min) * rand());
}

/** Tempo de "digitando..." de um balão: proporcional ao tamanho, com variação de ±20%. */
export function typingMs(text: string, rand: () => number = Math.random): number {
  const base = text.length * timing.msPerChar() * (0.8 + 0.4 * rand());
  return Math.round(Math.min(timing.typingMax(), Math.max(timing.typingMin(), base)));
}

function splitSentences(paragraph: string, target: number): string[] {
  const sentences = paragraph.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) ?? [paragraph];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && (cur + s).trim().length > target) {
      out.push(cur.trim());
      cur = "";
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Quebra a resposta em balões como uma pessoa faria: por parágrafo; parágrafo longo vira
 * frases agrupadas; listas (linhas com "-", "•" ou número) ficam juntas no mesmo balão.
 */
export function splitIntoBubbles(text: string): string[] {
  const target = timing.bubbleChars();
  const max = Math.max(1, timing.maxBubbles());
  const paragraphs = text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  const pieces: string[] = [];
  for (const p of paragraphs) {
    const isList = /^\s*([-•*]|\d+[.)])\s/m.test(p);
    if (isList || p.length <= target) pieces.push(p);
    else pieces.push(...splitSentences(p, target));
  }

  // junta pedaços muito curtos ("Perfeito!") com o seguinte, como uma pessoa escreveria
  const merged: string[] = [];
  for (const piece of pieces) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && prev.length < 40 && !/[?]$/.test(prev) && prev.length + piece.length < target) {
      merged[merged.length - 1] = `${prev}\n${piece}`;
    } else merged.push(piece);
  }

  if (merged.length <= max) return merged.length ? merged : [text.trim()];
  return [...merged.slice(0, max - 1), merged.slice(max - 1).join("\n\n")];
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface BubbleTransport {
  /** marca a conversa como lida (opcional) */
  markSeen?: () => Promise<void>;
  /** liga/desliga o "digitando..." (opcional) */
  setTyping?: (on: boolean) => Promise<void>;
  /** envia um balão; typingMs é o tempo de "digitando" para canais que fazem isso sozinhos */
  send: (text: string, typingMs: number) => Promise<void>;
  /** o canal já espera o typingMs dentro do send (ex.: Evolution com "delay") */
  typingInsideSend?: boolean;
}

/**
 * Envia a resposta em ritmo humano: lê → (digitando → balão → pausa)×N.
 * Falhas em "lida" ou "digitando" não impedem o envio; falha no envio de um balão interrompe.
 */
export async function sendHumanized(text: string, t: BubbleTransport): Promise<void> {
  if (!humanizeEnabled()) {
    await t.send(text, 0);
    return;
  }
  const bubbles = splitIntoBubbles(text);
  await t.markSeen?.().catch(() => undefined);
  await sleep(jitter(timing.readMin(), timing.readMax()));
  for (let i = 0; i < bubbles.length; i++) {
    const ms = typingMs(bubbles[i]);
    if (t.typingInsideSend) {
      await t.send(bubbles[i], ms);
    } else {
      await t.setTyping?.(true).catch(() => undefined);
      await sleep(ms);
      await t.setTyping?.(false).catch(() => undefined);
      await t.send(bubbles[i], ms);
    }
    if (i < bubbles.length - 1) await sleep(jitter(timing.gapMin(), timing.gapMax()));
  }
}
