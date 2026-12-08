import type Database from 'better-sqlite3';
import type { ChunkType, FileChunk } from './chunker.js';

export interface LexicalSearchHit {
  file_path: string;
  start_line: number;
  end_line: number;
  chunk_type: ChunkType;
  content_hash: string;
  score: number;
  snippet: string;
  provenance: {
    workspace_id: string;
    locator: string;
  };
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 2);
}

export class LexicalIndex {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  replaceWorkspaceChunks(workspaceId: string, chunks: FileChunk[]): void {
    const deleteStmt = this.db.prepare(
      'DELETE FROM workspace_chunks WHERE workspace_id = ?',
    );
    const insertStmt = this.db.prepare(
      `INSERT INTO workspace_chunks (
        id, workspace_id, file_path, start_line, end_line, content_hash, chunk_type, content, tokens_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const tx = this.db.transaction(() => {
      deleteStmt.run(workspaceId);
      for (const chunk of chunks) {
        const id = `${workspaceId}:${chunk.file_path}:${chunk.start_line}-${chunk.end_line}`;
        const termFreq: Record<string, number> = {};
        const tokens = [
          ...tokenize(chunk.file_path),
          ...tokenize(chunk.file_path), // boost path matches
          ...tokenize(chunk.content),
        ];
        for (const tok of tokens) {
          termFreq[tok] = (termFreq[tok] ?? 0) + 1;
        }
        insertStmt.run(
          id,
          workspaceId,
          chunk.file_path,
          chunk.start_line,
          chunk.end_line,
          chunk.content_hash,
          chunk.chunk_type,
          chunk.content,
          JSON.stringify(termFreq),
        );
      }
    });

    tx();
  }

  getChunkCount(workspaceId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) as cnt FROM workspace_chunks WHERE workspace_id = ?')
      .get(workspaceId) as { cnt: number };
    return row.cnt;
  }

  search(workspaceId: string, query: string, limit = 10): LexicalSearchHit[] {
    const queryTerms = Array.from(new Set(tokenize(query)));
    if (queryTerms.length === 0) return [];

    const rows = this.db
      .prepare(
        `SELECT file_path, start_line, end_line, content_hash, chunk_type, content, tokens_json
         FROM workspace_chunks WHERE workspace_id = ?`,
      )
      .all(workspaceId) as Array<{
      file_path: string;
      start_line: number;
      end_line: number;
      content_hash: string;
      chunk_type: ChunkType;
      content: string;
      tokens_json: string;
    }>;

    const totalDocs = rows.length;
    if (totalDocs === 0) return [];

    // Compute document frequency per query term
    const parsedRows = rows.map((r) => ({
      ...r,
      tf: JSON.parse(r.tokens_json) as Record<string, number>,
    }));

    const df = new Map<string, number>();
    for (const term of queryTerms) {
      let count = 0;
      for (const r of parsedRows) {
        if ((r.tf[term] ?? 0) > 0) count++;
      }
      df.set(term, count);
    }

    const hits: LexicalSearchHit[] = [];
    for (const r of parsedRows) {
      let score = 0;
      const docLen = Object.values(r.tf).reduce((acc, v) => acc + v, 0) || 1;
      for (const term of queryTerms) {
        const tfVal = r.tf[term] ?? 0;
        if (tfVal === 0) continue;
        const termDf = df.get(term) ?? 0;
        const idf = Math.log(1 + (totalDocs - termDf + 0.5) / (termDf + 0.5));
        const tfNorm = (tfVal * 1.5) / (tfVal + 0.5 + 0.5 * (docLen / 120));
        score += idf * tfNorm;
      }

      if (score > 0) {
        const snippet = r.content.split(/\r?\n/).slice(0, 6).join('\n');
        hits.push({
          file_path: r.file_path,
          start_line: r.start_line,
          end_line: r.end_line,
          chunk_type: r.chunk_type,
          content_hash: r.content_hash,
          score: Number(score.toFixed(4)),
          snippet,
          provenance: {
            workspace_id: workspaceId,
            locator: `${r.file_path}:${r.start_line}-${r.end_line}`,
          },
        });
      }
    }

    hits.sort((a, b) => b.score - a.score || a.file_path.localeCompare(b.file_path));
    return hits.slice(0, Math.min(Math.max(limit, 1), 50));
  }
}
