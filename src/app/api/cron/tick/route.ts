import { after } from "next/server";
import { cronAuthError, runJob } from "@/lib/jobs/handler";
import { registry } from "@/lib/jobs/registry";
import { dueJobs } from "@/lib/jobs/schedule";

// Called every 5 minutes by the Cloudflare cron Worker (workers/cron). Answers at once and runs
// whatever is due in after(), in order, so a slow Kite login never times out the caller.
export async function POST(req: Request) {
  const denied = cronAuthError(req);
  if (denied) return denied;
  const jobs = dueJobs(new Date());
  if (jobs.length)
    after(async () => {
      for (const job of jobs) {
        const r = await runJob(job, registry[job]);
        if (r.status === "failed") console.error(`[tick] ${job} failed`, r.error);
      }
    });
  return Response.json({ ok: true, jobs }, { status: 202 });
}
