import { beforeEach, describe, expect, it, vi } from "vitest";
import { priceLatest, settings } from "@/db/schema";

// Unit: DB, Yahoo, Kite, the job runner and next/server are mocked. refreshLatest itself is real,
// so the primary wiring (Kite first, Yahoo for the rest) is exercised end to end.
const state = vi.hoisted(() => ({
  latest: [] as { id: string; asOf: Date }[],
  claim: true, // live_prices:* guard
  healClaim: true, // kite_heal:* throttle
  claimed: [] as string[],
  written: [] as { instrumentId: string; source: string; price: string; prevClose: string | null }[],
}));

vi.mock("@/db", () => {
  // Every builder method returns the chain; awaiting it yields `value`.
  const chain = (value: unknown, onValues?: (v: unknown) => void): unknown => {
    const c: unknown = new Proxy(
      {},
      {
        get: (_t, k) =>
          k === "then"
            ? (ok: (v: unknown) => void) => ok(typeof value === "function" ? value() : value)
            : (...args: unknown[]) => {
                if (k === "values") onValues?.(args[0]);
                return c;
              },
      },
    );
    return c;
  };
  return {
    db: {
      select: () => chain(state.latest),
      insert: (t: unknown) => {
        if (t !== settings)
          return chain(undefined, (rows) => t === priceLatest && state.written.push(...(rows as typeof state.written)));
        let key = "";
        const won = () => (key.startsWith("kite_heal:") ? state.healClaim : state.claim);
        return chain(
          () => (won() ? (state.claimed.push(key), [{ key }]) : []),
          (v) => (key = (v as { key: string }).key),
        );
      },
      update: () => chain(undefined),
    },
  };
});

const after = vi.fn();
vi.mock("next/server", () => ({ after: (p: unknown) => after(p) }));

const spark = vi.fn();
const chart = vi.fn();
vi.mock("./yahoo", async (orig) => ({ ...(await orig<typeof import("./yahoo")>()), spark, chart }));

const getConnection = vi.fn();
const kiteCredentialsReadable = vi.fn(async () => true);
vi.mock("@/lib/brokers/connections", () => ({ getConnection, kiteCredentialsReadable, setStatus: vi.fn() }));
const getOhlc = vi.fn();
vi.mock("@/lib/mcp/kite/tools", () => ({ getOhlc }));
const withKite = vi.fn(async (fn: (call: unknown) => unknown) => fn({}));
vi.mock("@/lib/mcp/kite/auth", () => ({ withKite }));
const runJob = vi.fn();
const lastCompletedAt = vi.fn();
vi.mock("@/lib/jobs/handler", () => ({ runJob, lastCompletedAt }));
vi.mock("@/lib/jobs/registry", () => ({ registry: { "kite-login": "LOGIN_FN", "kite-sync": "SYNC_FN" } }));

const { ensureFresh, kiteHealAction, kiteQuotes, marketStatus } = await import("./live");
const { refreshLatest } = await import("./prices");
const { YahooError } = await import("./yahoo");

type Inst = Parameters<typeof ensureFresh>[0][number];
const mk = (sym: string, o: Partial<Inst> = {}): Inst => ({
  id: sym,
  market: "IN",
  exchange: "NSE",
  brokerSymbol: sym,
  yahooSymbol: `${sym}.NS`,
  yahooSymbolOverride: null,
  name: sym,
  sector: null,
  industry: null,
  sectorOverridden: false,
  marketCap: null,
  assetClass: "equity",
  currency: "INR",
  isBenchmark: false,
  priceUnavailable: false,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...o,
});

const OPEN = new Date("2026-11-13T06:00:00Z"); // Fri 11:30 IST; NY 01:00 (closed)
const SAT = new Date("2026-11-14T06:00:00Z");
const quotes = (syms: string[]) => new Map(syms.map((s) => [s, { price: 100, time: OPEN, prevClose: 99 }]));
const sparkSymbols = () => spark.mock.calls.flatMap((c) => c[0] as string[]);

const ohlc = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, { price: 200, prevClose: 190 }]));
const sinceReset = new Date("2026-11-13T05:30:00Z"); // 11:00 IST, after the 06:00 IST reset

beforeEach(() => {
  state.latest = [];
  state.claim = true;
  state.healClaim = true;
  state.claimed = [];
  state.written = [];
  for (const m of [after, spark, chart, getConnection, getOhlc, runJob, lastCompletedAt]) m.mockReset();
  withKite.mockClear();
  spark.mockImplementation(async (syms: string[]) => quotes(syms));
  // Kite is not connected unless a test says so: Yahoo prices everything.
  // kiteQuotes checks expiry against the real clock, so a connected token must outlive "now", not OPEN.
  getConnection.mockResolvedValue({ status: "disconnected", tokenExpiresAt: null, credentialsSet: false });
  lastCompletedAt.mockResolvedValue(null);
  runJob.mockResolvedValue({ runId: "r", status: "completed" });
});
const connected = () =>
  getConnection.mockResolvedValue({ status: "connected", tokenExpiresAt: new Date(Date.now() + 3_600_000), credentialsSet: true });
/** The after() argument that is a promise (the price refresh), not a callback (the self-heal). */
const afterPromise = () => after.mock.calls.map((c) => c[0]).find((a) => a instanceof Promise);
const afterCallbacks = () => after.mock.calls.map((c) => c[0]).filter((a) => typeof a === "function") as (() => Promise<void>)[];

describe("ensureFresh", () => {
  it("refreshes only open-market instruments whose price is stale or missing", async () => {
    const [fresh, stale, missing, us] = [mk("FRESH"), mk("STALE"), mk("MISSING"), mk("AAPL", { market: "US", currency: "USD", yahooSymbol: "AAPL" })];
    state.latest = [
      { id: "FRESH", asOf: new Date(OPEN.getTime() - 10_000) },
      { id: "STALE", asOf: new Date(OPEN.getTime() - 120_000) },
    ];
    expect(await ensureFresh([fresh, stale, missing, us], { now: OPEN })).toBe("refreshed");
    expect(sparkSymbols().sort()).toEqual(["MISSING.NS", "STALE.NS"]);
    expect(state.written.map((r) => r.instrumentId).sort()).toEqual(["MISSING", "STALE"]);
  });

  it("nothing stale → no Yahoo call", async () => {
    state.latest = [{ id: "A", asOf: OPEN }];
    expect(await ensureFresh([mk("A")], { now: OPEN })).toBe("fresh");
    expect(spark).not.toHaveBeenCalled();
  });

  it("closed markets are skipped without touching the DB or Yahoo; marketStatus agrees", async () => {
    expect(await ensureFresh([mk("A"), mk("SPY", { market: "US" })], { now: SAT })).toBe("closed");
    expect(spark).not.toHaveBeenCalled();
    expect(marketStatus(SAT)).toEqual({ IN: { open: false }, US: { open: false } });
    expect(marketStatus(OPEN)).toEqual({ IN: { open: true }, US: { open: false } });
  });

  it("another instance refreshed this set within the guard window → skip", async () => {
    state.claim = false;
    expect(await ensureFresh([mk("A")], { now: OPEN })).toBe("recent");
    expect(spark).not.toHaveBeenCalled();
  });

  it("budget elapsed → returns pending, hands the rest to after(), and the refresh still lands", async () => {
    let release!: () => void;
    spark.mockImplementation(
      (syms: string[]) => new Promise((r) => (release = () => r(quotes(syms)))),
    );
    const t0 = Date.now();
    expect(await ensureFresh([mk("SLOW")], { now: OPEN, budgetMs: 20 })).toBe("pending");
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(afterPromise()).toBeDefined();
    release();
    await afterPromise();
    expect(state.written.map((r) => r.instrumentId)).toEqual(["SLOW"]);
  });

  it("concurrent calls for the same set share one in-flight refresh", async () => {
    const list = [mk("A"), mk("B")];
    const [a, b] = await Promise.all([ensureFresh(list, { now: OPEN }), ensureFresh([...list].reverse(), { now: OPEN })]);
    expect([a, b]).toEqual(["refreshed", "refreshed"]);
    expect(spark).toHaveBeenCalledOnce();
    // Settled: a later call starts a new refresh.
    await ensureFresh(list, { now: OPEN });
    expect(spark).toHaveBeenCalledTimes(2);
  });
});

describe("refreshLatest primary source", () => {
  it("primary-priced instruments skip Yahoo and are written as mcp with their prevClose; the rest go to Yahoo", async () => {
    const primary = vi.fn(async () => new Map([["K", { price: 50, prevClose: 48.5 }], ["NOCLOSE", { price: 7, prevClose: null }], ["ZERO", { price: 0, prevClose: 1 }]]));
    const fallback = vi.fn(async () => new Map<string, number>());
    const r = await refreshLatest([mk("K"), mk("NOCLOSE"), mk("ZERO"), mk("Y")], { primary, fallback });
    expect(sparkSymbols().sort()).toEqual(["Y.NS", "ZERO.NS"]); // a zero price is no price
    expect(fallback).not.toHaveBeenCalled();
    expect(state.written).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ instrumentId: "K", source: "mcp", price: "50", prevClose: "48.5" }),
        // null: the upsert's coalesce keeps the stored previous close.
        expect.objectContaining({ instrumentId: "NOCLOSE", source: "mcp", price: "7", prevClose: null }),
        expect.objectContaining({ instrumentId: "Y", source: "yahoo", prevClose: "99" }),
        expect.objectContaining({ instrumentId: "ZERO", source: "yahoo" }),
      ]),
    );
    expect(state.written).toHaveLength(4);
    expect(r).toEqual({ primary: 2, yahoo: 2, fallback: 0, unavailable: 0, kept: 0 });
  });

  it("primary prices everything → no Yahoo call; what primary and Yahoo both miss still reaches fallback", async () => {
    await refreshLatest([mk("A")], { primary: async () => new Map([["A", { price: 1, prevClose: null }]]) });
    expect(spark).not.toHaveBeenCalled();

    spark.mockResolvedValue(new Map());
    chart.mockRejectedValue(new YahooError("chart B.NS: HTTP 500", 500));
    const fallback = vi.fn(async () => new Map([["B", 9]]));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await refreshLatest([mk("A"), mk("B")], { primary: async () => new Map([["A", { price: 1, prevClose: null }]]), fallback });
    err.mockRestore();
    expect(fallback).toHaveBeenCalledWith([expect.objectContaining({ id: "B" })]);
    expect(r).toMatchObject({ primary: 1, yahoo: 0, fallback: 1 });
  });
});

describe("kiteQuotes (primary for IN)", () => {
  it("ensureFresh prices IN from Kite OHLC keyed EXCHANGE:SYMBOL; Yahoo only gets what Kite missed", async () => {
    connected();
    getOhlc.mockResolvedValue(ohlc(["NSE:HIT"]));
    await ensureFresh([mk("HIT"), mk("MISS")], { now: OPEN });
    expect(getOhlc).toHaveBeenCalledWith({}, ["NSE:HIT", "NSE:MISS"]);
    expect(getOhlc).toHaveBeenCalledOnce();
    expect(sparkSymbols()).toEqual(["MISS.NS"]);
    expect(state.written).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ instrumentId: "HIT", source: "mcp", price: "200", prevClose: "190" }),
        expect.objectContaining({ instrumentId: "MISS", source: "yahoo" }),
      ]),
    );
  });

  it("not connected or expired → empty map without calling Kite; US never asked", async () => {
    getConnection.mockResolvedValueOnce({ status: "stale", tokenExpiresAt: null });
    expect((await kiteQuotes([mk("A")])).size).toBe(0);
    getConnection.mockResolvedValueOnce({ status: "connected", tokenExpiresAt: new Date(Date.now() - 1) });
    expect((await kiteQuotes([mk("A")])).size).toBe(0);
    expect(await kiteQuotes([mk("AAPL", { market: "US" })])).toEqual(new Map());
    expect(withKite).not.toHaveBeenCalled();
  });

  it("swallows Kite and connection errors; drops non-positive prices", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    connected();
    withKite.mockRejectedValueOnce(new Error("session expired"));
    await expect(kiteQuotes([mk("A")])).resolves.toEqual(new Map());
    getConnection.mockRejectedValueOnce(new Error("db down"));
    await expect(kiteQuotes([mk("A")])).resolves.toEqual(new Map());
    err.mockRestore();
    getOhlc.mockResolvedValue({ "NSE:A": { price: 0, prevClose: 5 }, "NSE:B": { price: 3, prevClose: null } });
    expect(await kiteQuotes([mk("A"), mk("B")])).toEqual(new Map([["B", { price: 3, prevClose: null }]]));
  });
});

describe("Kite self-heal", () => {
  const ok = {
    status: "connected" as const,
    tokenExpiresAt: new Date(OPEN.getTime() + 3_600_000),
    credentialsSet: true,
    lastLoginAt: sinceReset,
    lastSyncAt: new Date(OPEN.getTime() - 10 * 60_000),
  };
  const yesterday = new Date("2026-11-12T09:00:00Z");

  it("decides login when the session is unusable, sync when it is over an hour old, else nothing", () => {
    expect(kiteHealAction(ok, OPEN)).toBeNull();
    expect(kiteHealAction({ ...ok, status: "stale" }, OPEN)).toBe("kite-login");
    expect(kiteHealAction({ ...ok, status: "login_failed" }, OPEN)).toBe("kite-login");
    expect(kiteHealAction({ ...ok, tokenExpiresAt: new Date(OPEN.getTime() - 1) }, OPEN)).toBe("kite-login");
    // Session predates today's 06:00 IST reset (00:30 UTC): dead even if the JWT has not expired.
    expect(kiteHealAction({ ...ok, lastLoginAt: yesterday, lastSyncAt: yesterday }, OPEN)).toBe("kite-login");
    expect(kiteHealAction({ ...ok, lastLoginAt: new Date("2026-11-13T00:29:00Z"), lastSyncAt: null }, OPEN)).toBe("kite-login");
    expect(kiteHealAction({ ...ok, lastLoginAt: new Date("2026-11-13T00:30:00Z"), lastSyncAt: null }, OPEN)).toBe("kite-sync");
    // A sync after the reset proves the session too (manual OAuth reconnect leaves no login row).
    expect(kiteHealAction({ ...ok, lastLoginAt: null }, OPEN)).toBeNull();
    expect(kiteHealAction({ ...ok, lastSyncAt: new Date(OPEN.getTime() - 61 * 60_000) }, OPEN)).toBe("kite-sync");
  });

  it("closed market or no stored credentials → nothing", () => {
    expect(kiteHealAction({ ...ok, status: "stale" }, SAT)).toBeNull();
    expect(kiteHealAction({ ...ok, status: "stale" }, new Date("2026-11-13T11:00:00Z"))).toBeNull(); // 16:30 IST
    expect(kiteHealAction({ ...ok, status: "disconnected", credentialsSet: false }, OPEN)).toBeNull();
  });

  it("an IN render schedules the heal in after(); it runs the decided job through runJob", async () => {
    getConnection.mockResolvedValue({ status: "stale", tokenExpiresAt: null, credentialsSet: true });
    await ensureFresh([mk("A")], { now: OPEN });
    const [heal] = afterCallbacks();
    expect(runJob).not.toHaveBeenCalled(); // nothing inside the render
    await heal();
    expect(state.claimed).toContain("kite_heal:kite-login");
    expect(runJob).toHaveBeenCalledWith("kite-login", "LOGIN_FN");

    runJob.mockClear();
    connected();
    lastCompletedAt.mockImplementation(async (job: string) => (job === "kite-login" ? sinceReset : new Date(OPEN.getTime() - 2 * 3_600_000)));
    await ensureFresh([mk("A")], { now: OPEN });
    await afterCallbacks().at(-1)!();
    expect(runJob).toHaveBeenCalledWith("kite-sync", "SYNC_FN");
  });

  it("stored secrets this deployment can't decrypt (local dev on prod's DB) → no job, nothing claimed", async () => {
    getConnection.mockResolvedValue({ status: "stale", tokenExpiresAt: null, credentialsSet: true });
    kiteCredentialsReadable.mockResolvedValueOnce(false);
    await ensureFresh([mk("A")], { now: OPEN });
    await afterCallbacks().at(-1)!();
    expect(runJob).not.toHaveBeenCalled();
    expect(state.claimed.filter((k: string) => k.startsWith("kite_heal"))).toEqual([]);
  });

  it("throttle claim held by another attempt → no job; US-only or closed renders schedule nothing", async () => {
    getConnection.mockResolvedValue({ status: "stale", tokenExpiresAt: null, credentialsSet: true });
    state.healClaim = false;
    await ensureFresh([mk("A")], { now: OPEN });
    await afterCallbacks()[0]();
    expect(runJob).not.toHaveBeenCalled();

    after.mockReset();
    await ensureFresh([mk("A")], { now: SAT });
    await ensureFresh([mk("SPY", { market: "US", yahooSymbol: "SPY" })], { now: new Date("2026-11-13T16:00:00Z") });
    expect(afterCallbacks()).toEqual([]);
  });

  it("never throws into the page: heal errors are logged, and outside a request it is skipped", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    getConnection.mockResolvedValue({ status: "stale", tokenExpiresAt: null, credentialsSet: true });
    runJob.mockRejectedValue(new Error("boom"));
    await ensureFresh([mk("A")], { now: OPEN });
    await expect(afterCallbacks()[0]()).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledWith("[live] kite self-heal failed:", "boom");
    err.mockRestore();

    after.mockImplementation(() => {
      throw new Error("`after` was called outside a request scope");
    });
    await expect(ensureFresh([mk("B")], { now: OPEN })).resolves.toBe("refreshed");
  });
});
