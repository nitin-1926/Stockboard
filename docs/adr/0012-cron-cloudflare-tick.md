# 0012. Cron from a Cloudflare Worker tick; the schedule lives in the app

- Status: Accepted
- Date: 2026-11-17
- Supersedes: [0008](0008-cron-github-actions.md)

## Context

ADR 0008 put every schedule in GitHub Actions. In practice (2026-11-13 to 11-17) GitHub's scheduler ran the 5-minute price job about 9 times in 5 days, the hourly Kite sync about 10 times, mostly hours late (the "08:00 IST" login ran at 15:29 IST on Monday and not at all on Tuesday). Scheduled workflows are best-effort on GitHub and are delayed or dropped under load, so the Kite session expired and the dashboard drifted from the Kite app.

## Decision

- A Cloudflare Worker (`workers/cron`, free plan) has one cron trigger, `*/5 * * * *`, and POSTs `/api/cron/tick` with the `CRON_SECRET` bearer.
- The app decides what runs: `dueJobs(now)` in `src/lib/jobs/schedule.ts` returns jobs whose slot falls in the last 5 minutes, and the tick route runs them in `after()` through `runJob` (overlap guard, sync_runs tracking). `SCHEDULES` is now the only schedule; it also drives the stale banners.
- The Worker is built and deployed with Cloudflare's `cf` CLI (Wrangler's successor, release candidate at the time): config in `workers/cron/cloudflare.config.ts`, the Cloudflare Vite plugin as bundler, `cf` pinned as a dev dependency of that folder. The folder is its own npm package, excluded from the app's tsconfig and ESLint.
- GitHub workflows keep `workflow_dispatch` for manual runs; their `schedule` blocks and the keepalive workflow are removed.
- ADR 0011's page-load self-heal stays as the second line: when someone has the app open in market hours, a missed login or sync is repaired anyway.

## Consequences

- Cloudflare cron fires within seconds of the minute; 288 Worker invocations a day, far under the free 100k/day.
- One extra account (Cloudflare) and one more holder of `CRON_SECRET`.
- Changing a schedule is a code change in one file; the Worker never needs redeploying for it.

## Alternatives rejected

- Keep GitHub Actions: measured unreliable, see Context.
- Vercel Cron: Hobby allows one run per day per job with hour-level jitter.
- cron-job.org: works, but the job list would live in a web UI instead of the repo.
- One Cloudflare trigger per job: the free plan caps cron triggers, and two copies of the schedule drift.
