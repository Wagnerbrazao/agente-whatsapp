// Busca em documentos da empresa (políticas, FAQ, materiais).
// RAG léxico: trechos indexados com full-text search do Postgres em português,
// sem acento. Sem dependência de chave de embeddings; dá para trocar por pgvector depois
// mantendo a mesma função searchDocuments().

import { prisma } from "../db";
import { fold } from "../util";

const STOPWORDS = new Set(
  "a o as os de da do das dos e em no na nos nas um uma uns umas para por com sem que qual quais quanto como voces voce vcs eu meu minha se ser ter tem sao esta estao isso essa esse ou ao aos me te lhe pra pro sobre mais menos muito ja nao sim oi ola bom dia boa tarde noite".split(
    " ",
  ),
);

export function chunkText(content: string, maxLen = 700): string[] {
  const paragraphs = content.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = "";
  for (const p of paragraphs) {
    if ((current + "\n\n" + p).length > maxLen && current) {
      chunks.push(current);
      current = p;
    } else {
      current = current ? `${current}\n\n${p}` : p;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export async function saveDocument(input: { companyId: string; unitId?: string | null; title: string; content: string }) {
  return prisma.document.create({
    data: {
      companyId: input.companyId,
      unitId: input.unitId ?? null,
      title: input.title,
      content: input.content,
      chunks: {
        create: chunkText(input.content).map((c, idx) => ({
          companyId: input.companyId,
          unitId: input.unitId ?? null,
          idx,
          content: `${input.title}\n${c}`,
        })),
      },
    },
  });
}

export interface DocumentHit {
  titulo: string;
  trecho: string;
  relevancia: number;
}

export async function searchDocuments(params: {
  companyId: string;
  unitIds: string[];
  query: string;
  limit?: number;
}): Promise<DocumentHit[]> {
  const terms = fold(params.query)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
  if (!terms.length) return [];
  const tsquery = terms.join(" | ");

  const rows = await prisma.$queryRaw<Array<{ title: string; content: string; rank: number }>>`
    SELECT d."title", c."content",
           ts_rank(to_tsvector('portuguese', immutable_unaccent(c."content")),
                   to_tsquery('portuguese', ${tsquery})) AS rank
    FROM "DocumentChunk" c
    JOIN "Document" d ON d."id" = c."documentId"
    WHERE c."companyId" = ${params.companyId}
      AND (c."unitId" IS NULL OR c."unitId" = ANY(${params.unitIds}))
      AND to_tsvector('portuguese', immutable_unaccent(c."content")) @@ to_tsquery('portuguese', ${tsquery})
    ORDER BY rank DESC
    LIMIT ${params.limit ?? 3}
  `;
  return rows.map((r) => ({ titulo: r.title, trecho: r.content, relevancia: Number(Number(r.rank).toFixed(3)) }));
}
