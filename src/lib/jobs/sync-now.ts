// "Sync now" from the header, for every signed-in or share-link viewer. Kite access is read-only and
// the request carries no input, so the risk is load, not data: a sync that finished within the last
// minute (or one already running) answers without touching Kite, and a DB claim stops parallel clicks.
import { getConnection, kiteCredentialsReadable } from "@/lib/brokers/connections";
import { claim, kiteSessionUsable } from "@/lib/market/live";
import { isRunning, lastCompletedAt, runJob } from "./handler";
import { registry } from "./registry";

export const SYNC_NOW_MIN_GAP_MS = 60_000;
const CLAIM_MS = 45_000;

export type SyncNowResult =
  | { status: "synced"; at: string }
  | { status: "fresh"; at: string }
  | { status: "running" }
  | { status: "failed"; step?: string };

export type SyncNowPlan = "running" | "fresh" | "kite-login" | "kite-sync";

/** Pure: what a click should do. An unusable Kite session needs a login first (it chains the sync). */
export function planSyncNow(
  s: { running: boolean; lastSyncAt: Date | null; sessionUsable: boolean; credentialsSet: boolean },
  now: Date,
): SyncNowPlan {
  if (s.running) return "running";
  if (s.lastSyncAt && now.getTime() - s.lastSyncAt.getTime() < SYNC_NOW_MIN_GAP_MS) return "fresh";
  if (!s.sessionUsable && s.credentialsSet) return "kite-login";
  return "kite-sync";
}

/** Holdings + trades from Kite (logging in first if needed), then prices; views recompute on read. */
export async function syncNow(now = new Date()): Promise<SyncNowResult> {
  const [conn, lastLoginAt, lastSyncAt, loginRunning, syncRunning] = await Promise.all([
    getConnection("kite"),
    lastCompletedAt("kite-login"),
    lastCompletedAt("kite-sync"),
    isRunning("kite-login"),
    isRunning("kite-sync"),
  ]);
  const plan = planSyncNow(
    {
      running: loginRunning || syncRunning,
      lastSyncAt,
      sessionUsable: kiteSessionUsable({ ...conn, lastLoginAt, lastSyncAt }, now),
      credentialsSet: conn.credentialsSet,
    },
    now,
  );
  if (plan === "running") return { status: "running" };
  if (plan === "fresh") return { status: "fresh", at: lastSyncAt!.toISOString() };
  // Stored secrets this deployment can't decrypt (local dev shares prod's DB with another key):
  // running a job here would only record a failure on the shared connection.
  if (conn.credentialsSet && !(await kiteCredentialsReadable())) return { status: "failed", step: "secrets unreadable here" };
  if (!(await claim("sync_now", CLAIM_MS))) return { status: "running" };

  const r = await runJob(plan, registry[plan]);
  // kite-login reports success even if its chained sync failed; the sync's own row decides.
  const synced = await lastCompletedAt("kite-sync");
  const ok = r.status === "completed" && synced != null && synced.getTime() >= now.getTime();
  if (!ok) {
    const { lastErrorStep } = await getConnection("kite");
    return { status: "failed", ...(lastErrorStep ? { step: lastErrorStep } : {}) };
  }
  // Prices for whatever market is open (Kite quotes first); a closed market keeps its close.
  await runJob("prices-intraday", registry["prices-intraday"]);
  return { status: "synced", at: synced.toISOString() };
}
