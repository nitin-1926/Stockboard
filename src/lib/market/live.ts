// On-demand price freshness for page renders (supplements the cron in docs/adr/0006 / 0008).
// A view calls ensureFresh(instruments) before reading price_latest: anything stale in an
// OPEN market is refreshed (Kite OHLC first for IN, then Yahoo; docs/adr/0011), bounded by a
// time budget so the page never waits long. Closed markets do nothing: the last close stands.
// While NSE is open a render also self-heals the Kite session/sync in after() (no cron needed).
import { createHash } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { after } from "next/server";
import { db } from "@/db";
import { type instruments, priceLatest, settings } from "@/db/schema";
import { type ConnectionStatus, getConnection, kiteCredentialsReadable } from "@/lib/brokers/connections";
import { lastCompletedAt, runJob } from "@/lib/jobs/handler";
import { isMarketOpen } from "@/lib/jobs/schedule";
import { withKite } from "@/lib/mcp/kite/auth";
import { getOhlc } from "@/lib/mcp/kite/tools";
import { type QuoteSource, refreshLatest } from "./prices";

type Instrument = typeof instruments.$inferSelect;

export type MarketStatus = { IN: { open: boolean }; US: { open: boolean } };

/** Regular-session status per market (holidays not modelled, see schedule.ts). */
export function marketStatus(now = new Date()): MarketStatus {
  return { IN: { open: isMarketOpen("IN", now) }, US: { open: isMarketOpen("US", now) } };
}

const kiteKey = (i: Instrument) => `${i.exchange}:${i.brokerSymbol}`;

/**
 * Primary QuoteSource for IN instruments: one Kite `market ohlc` call keyed "NSE:INFY" (last price
 * + previous session close). Not connected / token expired → empty map without a network call,
 * and Yahoo prices everything. Never throws.
 */
export const kiteQuotes: QuoteSource = async (list) => {
  const inList = list.filter((i) => i.market === "IN");
  if (!inList.length) return new Map();
  try {
    const c = await getConnection("kite");
    if (c.status !== "connected" || (c.tokenExpiresAt && c.tokenExpiresAt.getTime() <= Date.now())) return new Map();
    const q = await withKite((call) => getOhlc(call, inList.map(kiteKey)));
    return new Map(
      inList.flatMap((i) => {
        const v = q[kiteKey(i)];
        return v && v.price > 0 ? [[i.id, v] as const] : [];
      }),
    );
  } catch (e) {
    console.error("[live] kite quotes failed:", e instanceof Error ? e.message : e);
    return new Map();
  }
};

/** Cross-instance guard: one refresh of the same instrument set per this window. */
export const GUARD_MS = 15_000;

export type FreshStatus = "closed" | "fresh" | "recent" | "refreshed" | "pending";

// Per-process dedupe: concurrent renders asking for the same set share one refresh.
const inflight = new Map<string, Promise<FreshStatus>>();

/**
 * Atomic claim on a settings row: succeeds only if nobody claimed `key` in the last `ms`
 * (DB clock), so parallel serverless instances don't stampede Yahoo/Kite.
 * ponytail: one settings row per distinct set (a few: holdings, watchlist); prune if sets churn.
 */
export async function claim(key: string, ms = GUARD_MS): Promise<boolean> {
  const rows = await db
    .insert(settings)
    .values({ key, value: {} })
    .onConflictDoUpdate({
      target: settings.key,
      set: { updatedAt: sql`now()` },
      setWhere: sql`${settings.updatedAt} < now() - make_interval(secs => ${ms / 1000})`,
    })
    .returning({ key: settings.key });
  return rows.length > 0;
}

async function refreshStale(open: Instrument[], key: string, maxAgeMs: number, now: Date): Promise<FreshStatus> {
  const latest = await db
    .select({ id: priceLatest.instrumentId, asOf: priceLatest.asOf })
    .from(priceLatest)
    .where(
      inArray(
        priceLatest.instrumentId,
        open.map((i) => i.id),
      ),
    );
  const asOf = new Map(latest.map((r) => [r.id, r.asOf.getTime()]));
  const stale = open.filter((i) => (asOf.get(i.id) ?? 0) < now.getTime() - maxAgeMs);
  if (!stale.length) return "fresh";
  if (!(await claim(key))) return "recent";
  await refreshLatest(stale, { primary: kiteQuotes });
  return "refreshed";
}

/**
 * Refresh price_latest for `list` instruments whose market is open and whose price is older
 * than maxAgeMs (or missing). Waits at most budgetMs; past that it returns "pending" and the
 * refresh finishes in after() (the next render shows it). Throws only on DB errors inside the
 * budget: callers on a page catch and log.
 */
export async function ensureFresh(
  list: Instrument[],
  { maxAgeMs = 60_000, budgetMs = 4_000, now = new Date() }: { maxAgeMs?: number; budgetMs?: number; now?: Date } = {},
): Promise<FreshStatus> {
  // price_unavailable = definitive Yahoo 404: retrying per render only burns the budget.
  const open = list.filter((i) => !i.priceUnavailable && isMarketOpen(i.market, now));
  if (!open.length) return "closed";
  if (open.some((i) => i.market === "IN")) scheduleKiteHeal(now);
  const key = `live_prices:${createHash("sha1")
    .update(open.map((i) => i.id).sort().join(","))
    .digest("hex")
    .slice(0, 16)}`;

  let work = inflight.get(key);
  if (!work) {
    work = refreshStale(open, key, maxAgeMs, now).finally(() => inflight.delete(key));
    inflight.set(key, work);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"pending">((r) => (timer = setTimeout(() => r("pending"), budgetMs)));
  const status = await Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  if (status === "pending") {
    const rest = work.catch((e) => console.error("[live] background price refresh failed", e));
    try {
      after(rest); // keep the serverless function alive until the refresh lands
    } catch {
      // Outside a request scope (scripts, tests): the promise simply runs on.
    }
  }
  return status;
}

/** A failed login is retried at most this often (across instances, via the settings claim). */
const LOGIN_RETRY_MS = 15 * 60_000;
const SYNC_RETRY_MS = 10 * 60_000;
/** A kite-sync older than this during NSE hours is re-run. */
const SYNC_MAX_AGE_MS = 60 * 60_000;

export type KiteHealState = Pick<ConnectionStatus, "status" | "tokenExpiresAt" | "credentialsSet"> & {
  /** finished_at of the newest completed kite-login / kite-sync run. */
  lastLoginAt: Date | null;
  lastSyncAt: Date | null;
};

/** Today's 06:00 IST (00:30 UTC), when Zerodha ends every Kite session. */
function sessionReset(now: Date): number {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) + 30 * 60_000;
}

/** Connected, token unexpired, and proved (login or sync) after today's 06:00 IST session reset. */
export function kiteSessionUsable(s: KiteHealState, now: Date): boolean {
  const reset = sessionReset(now);
  const sinceReset = (d: Date | null) => d != null && d.getTime() >= reset;
  return (
    s.status === "connected" &&
    !(s.tokenExpiresAt && s.tokenExpiresAt.getTime() <= now.getTime()) &&
    (sinceReset(s.lastLoginAt) || sinceReset(s.lastSyncAt))
  );
}

/**
 * Which Kite job a render during NSE hours should start, if any. The session is usable when it is
 * connected, its token unexpired, and something proved it after today's 06:00 IST reset (a completed
 * login, or a completed sync: a manual OAuth reconnect leaves no login row, the next sync proves it).
 * Unusable → kite-login (which chains kite-sync); usable but the sync is over an hour old → kite-sync.
 */
export function kiteHealAction(s: KiteHealState, now: Date): "kite-login" | "kite-sync" | null {
  if (!isMarketOpen("IN", now) || !s.credentialsSet) return null;
  if (!kiteSessionUsable(s, now)) return "kite-login";
  if (!s.lastSyncAt || s.lastSyncAt.getTime() < now.getTime() - SYNC_MAX_AGE_MS) return "kite-sync";
  return null;
}

const HEAL_RETRY_MS = { "kite-login": LOGIN_RETRY_MS, "kite-sync": SYNC_RETRY_MS } as const;
let healing: Promise<void> | undefined;

async function healKite(now: Date) {
  const [conn, lastLoginAt, lastSyncAt] = await Promise.all([
    getConnection("kite"),
    lastCompletedAt("kite-login"),
    lastCompletedAt("kite-sync"),
  ]);
  const job = kiteHealAction({ ...conn, lastLoginAt, lastSyncAt }, now);
  if (!job) return;
  // Local dev shares prod's DB but not its encryption key: a job here could only fail and mark the shared connection.
  if (conn.credentialsSet && !(await kiteCredentialsReadable())) return;
  if (!(await claim(`kite_heal:${job}`, HEAL_RETRY_MS[job]))) return;
  // Lazy: registry → prices-intraday → this module.
  const { registry } = await import("@/lib/jobs/registry");
  const r = await runJob(job, registry[job]); // overlap guard + sync_runs row
  console.info(`[live] kite self-heal ${job}: ${r.status}`);
}

/** Runs healKite after the response (shared per process). Outside a request: skipped. Never throws. */
function scheduleKiteHeal(now: Date) {
  try {
    after(
      () =>
        (healing ??= healKite(now)
          .catch((e) => console.error("[live] kite self-heal failed:", e instanceof Error ? e.message : e))
          .finally(() => (healing = undefined))),
    );
  } catch {
    // Not in a request scope (scripts, jobs): nobody is looking, the cron covers it.
  }
}
