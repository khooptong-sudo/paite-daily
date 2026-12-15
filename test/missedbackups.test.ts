import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkMissedBackups, failingJobs } from "../src/export";
import "./helpers"; // wipes tables before each test

const NOW = Date.parse("2026-12-16T05:00:00Z");
const row = (job: string, at: string, ok = 1) =>
  env.DB.prepare("INSERT INTO job_runs (job, ok, detail, created_at) VALUES (?1, ?2, 'x', ?3)").bind(job, ok, at).run();

describe("checkMissedBackups", () => {
  const saved = { o: env.OWNER_EMAIL, a: env.ALERT_EMAIL };
  afterEach(() => { env.OWNER_EMAIL = saved.o; env.ALERT_EMAIL = saved.a; vi.restoreAllMocks(); });
  const bind = (send: () => Promise<unknown>) => { env.OWNER_EMAIL = "own@example.org"; env.ALERT_EMAIL = { send } as unknown as SendEmail; };

  it("silent when every backup left a row today, failed rows included", async () => {
    const send = vi.fn(async () => ({})); bind(send);
    await row("backup", "2026-12-16 03:01:00");
    await row("wiki_backup", "2026-12-16 03:02:00", 0);
    await row("offsite", "2026-12-16 03:31:00");
    expect(await checkMissedBackups(env, NOW)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("a row from yesterday does not count; emails once and marks the missing jobs failed", async () => {
    const send = vi.fn(async () => ({})); bind(send);
    await row("backup", "2026-12-15 03:01:00");
    await row("wiki_backup", "2026-12-16 03:02:00");
    expect(await checkMissedBackups(env, NOW)).toEqual({ missing: ["backup", "offsite"] });
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0] as unknown[])[0]).toMatchObject({ to: ["own@example.org"], subject: "Paite Daily: backup, offsite did not run" });
    const { results } = await env.DB.prepare("SELECT job, ok, detail FROM job_runs WHERE detail LIKE 'did not run%' ORDER BY job").all();
    expect(results).toEqual([
      { job: "backup", ok: 0, detail: "did not run: no result since 2026-12-16 00:00:00 UTC" },
      { job: "offsite", ok: 0, detail: "did not run: no result since 2026-12-16 00:00:00 UTC" },
    ]);
  });

  it("two missed nights in a row show on the /review failing banner", async () => {
    bind(async () => ({}));
    await checkMissedBackups(env, NOW - 86_400_000);
    await checkMissedBackups(env, NOW);
    expect((await failingJobs(env.DB)).map((f) => f.job).sort()).toEqual(["backup", "offsite", "wiki_backup"]);
  });

  it("a throwing send still returns the missing list", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    bind(async () => { throw new Error("mail down"); });
    expect(await checkMissedBackups(env, NOW)).toEqual({ missing: ["backup", "wiki_backup", "offsite"] });
  });
});
