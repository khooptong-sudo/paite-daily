export interface Env {
  DB: D1Database;
  AUDIO: R2Bucket;
  ASSETS: Fetcher;
  TURNSTILE_SECRET: string;
  SESSION_SECRET: string;
  GITHUB_TOKEN: string;
  /** Backblaze B2 off-site copies; the nightly job fails (and alerts) if any of the five is missing. */
  B2_KEY_ID?: string;
  B2_APP_KEY?: string;
  B2_ENDPOINT?: string;
  B2_BUCKET?: string;
  B2_REGION?: string;
  TURNSTILE_SITE_KEY: string;
  REVIEWERS: string;
  OWNER_EMAIL: string;
  /** Cloudflare account and an Account Analytics: Read token, for the daily D1 rows-read alarm (d1watch.ts). */
  CF_ACCOUNT_ID?: string;
  CF_API_TOKEN?: string;
  OWNER_NAME?: string; // the owner's name on review pages and credits when no reviewer entry names them
  CORPUS_REPO: string;
  CORPUS_BRANCH: string;
  COMMUNITY_GOAL: string;
  DEEPSEEK_API_KEY?: string;
  /** Sign in with Google or Facebook (plan 043). A provider is on when both of its values are set. Secrets: never in wrangler.jsonc. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  FACEBOOK_APP_ID?: string;
  FACEBOOK_APP_SECRET?: string;
  /** Sign in with WhatsApp (plan 043 part B). On when the first three are set; the last two only add a reply message. Secrets: never in wrangler.jsonc. */
  WHATSAPP_NUMBER?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  WHATSAPP_APP_SECRET?: string;
  WHATSAPP_TOKEN?: string;
  WHATSAPP_PHONE_ID?: string;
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

/** The signed-in account behind a contribution (plan 043): its row id and its name, which is the only name a contribution carries. */
export type Contributor = { writerId: number; name: string };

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
