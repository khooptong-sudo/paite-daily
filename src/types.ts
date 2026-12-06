export interface Env {
  DB: D1Database;
  AUDIO: R2Bucket;
  ASSETS: Fetcher;
  TURNSTILE_SECRET: string;
  SESSION_SECRET: string;
  GITHUB_TOKEN: string;
  /** Backblaze B2 off-site copies; the job does nothing until all five are set. */
  B2_KEY_ID?: string;
  B2_APP_KEY?: string;
  B2_ENDPOINT?: string;
  B2_BUCKET?: string;
  B2_REGION?: string;
  TURNSTILE_SITE_KEY: string;
  REVIEWERS: string;
  OWNER_EMAIL: string;
  OWNER_NAME?: string; // the owner's name on review pages and credits when no reviewer entry names them
  CORPUS_REPO: string;
  CORPUS_BRANCH: string;
  COMMUNITY_GOAL: string;
  DEEPSEEK_API_KEY?: string;
  ALERT_EMAIL?: SendEmail;
  /** The Paite Wiki's own database: sources and their passages, kept apart from the main one. */
  WIKI: D1Database;
  /** Private bucket for the wiki's original files (PDFs, scans) and its nightly backups. */
  WIKI_FILES: R2Bucket;
  /** Bearer token for the owner's ingest scripts; unset or short means ingest is switched off. */
  WIKI_INGEST_TOKEN?: string;
  WIKI_PUBLIC?: string; // "1" opens /api/ask to visitors
  /** Workers AI, for the embedding model. Optional: without it the wiki uses keyword search only. */
  AI?: Ai;
  /** Vectorize index of approved passages (1,024 dimensions, cosine). Optional, as AI. */
  WIKI_VECTORS?: VectorizeIndex;
}

export interface Deps {
  verifyTurnstile(token: string, ip: string | null, env: Env): Promise<boolean>;
  verifyReviewer(req: Request, env: Env): Promise<string | null>;
  now(): number;
  /** The model call, swapped out in tests. */
  fetch?: typeof fetch;
}

export function json(data: unknown, status = 200, cache = "no-store"): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache },
  });
}
