// Stockboard cron: every 5 minutes, ask the app to run whatever is due.
// The schedule itself lives in the app (src/lib/jobs/schedule.ts → dueJobs); this Worker only ticks.
// GitHub Actions schedules ran hours late or not at all, which is why this exists (DEVLOG 2026-11-17).
const worker = {
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      fetch(`${env.APP_URL}/api/cron/tick`, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
      }).then(async (r) => {
        if (!r.ok) console.error(`tick ${r.status}: ${await r.text()}`);
      }),
    );
  },
};

export default worker;
