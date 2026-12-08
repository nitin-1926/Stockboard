import { describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/access";
import { ev } from "@/lib/ledger/__fixtures__/ev";

// buildRealisedView is pure; the DB and auth modules are only imported for the loader.
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/auth/access", () => ({ requireActor: vi.fn(), getActor: vi.fn() }));

const { buildRealisedView, fyOf } = await import("./realised");
type TradesInputs = import("./trades").TradesInputs;

const owner: Actor = { kind: "owner", email: "o@example.com", hideAmounts: false, via: "session" };
const hidden: Actor = { kind: "viewer", hideAmounts: true, via: "share-link" };
// 27 Nov 2026, midday IST: FY 2026-27.
const NOW = new Date("2026-11-27T06:30:00Z");

const INSTRUMENTS: TradesInputs["instruments"] = [
  { id: "INFY", symbol: "INFY", name: "Infosys", market: "IN", currency: "INR" },
  { id: "TCS", symbol: "TCS", name: "Tata Consultancy", market: "IN", currency: "INR" },
  { id: "AAPL", symbol: "AAPL", name: "Apple", market: "US", currency: "USD" },
];

const inputs: TradesInputs = {
  events: [
    // INFY: two lots at different costs. The 31 Mar sell takes all of lot 1 (long) and half of lot 2 (short).
    ev({ id: "b1", type: "buy", date: "2025-01-10", qty: 10, price: 100 }),
    ev({ id: "b2", type: "buy", date: "2025-06-10", qty: 10, price: 200 }),
    ev({ id: "s1", type: "sell", date: "2026-03-31", qty: 15, price: 300 }),
    ev({ id: "s2", type: "sell", date: "2026-04-01", qty: 5, price: 150 }),
    // AAPL: USD, cost at the buy-date rate, proceeds at the sell-date rate.
    ev({ id: "u1", instrumentId: "AAPL", type: "buy", date: "2026-05-01", qty: 2, price: 200, currency: "USD", fxRateInr: 84 }),
    ev({ id: "u2", instrumentId: "AAPL", type: "sell", date: "2026-06-01", qty: 1, price: 250, currency: "USD", fxRateInr: 85 }),
    // TCS: approximate opening; an inferred sell replaced by the real fill.
    ev({ id: "o1", instrumentId: "TCS", type: "opening", source: "opening", approximate: true, date: "2026-11-12", qty: 10, price: 1000 }),
    ev({ id: "inf", instrumentId: "TCS", type: "sell", source: "inferred", approximate: true, date: "2026-11-20", qty: 4, price: 1100 }),
    ev({ id: "t1", instrumentId: "TCS", type: "sell", date: "2026-11-20", qty: 4, price: 1050, executedAt: "2026-11-20T10:00:00+05:30" }),
  ],
  supersessions: [{ supersededId: "inf", supersedingId: "t1" }],
  instruments: INSTRUMENTS,
};

// Row ids: instrument and trade date.
const S1 = "INFY:2026-03-31";
const S2 = "INFY:2026-04-01";
const U2 = "AAPL:2026-06-01";
const T1 = "TCS:2026-11-20";

const view = (f: Parameters<typeof buildRealisedView>[2] = {}, actor = owner, now = NOW, inp = inputs) =>
  buildRealisedView(inp, actor, f, now);

describe("fyOf", () => {
  it("splits on 1 April", () => {
    expect(fyOf("2026-03-31")).toBe("2025-26");
    expect(fyOf("2026-04-01")).toBe("2026-27");
    expect(fyOf("2099-12-31")).toBe("2099-00");
  });
});

describe("buildRealisedView", () => {
  it("matches FIFO across two lots with different costs (avg cost, holding period, mixed term)", () => {
    const s1 = view({ fy: "2025-26" }).rows.find((r) => r.id === S1)!;
    expect(s1).toMatchObject({ qty: 15, sellPrice: 300, proceedsInr: 4500, costInr: 2000, pnlInr: 2500, term: "mixed" });
    expect(s1.avgCost).toBeCloseTo(2000 / 15);
    expect(s1.pnlPct).toBeCloseTo(1.25);
    // 10 shares held 445 days, 5 held 294 days.
    expect(s1.holdingDays).toBe(Math.round((10 * 445 + 5 * 294) / 15));
  });

  it("partial sell closes the rest of the second lot at its own cost", () => {
    const s2 = view().rows.find((r) => r.id === S2)!;
    expect(s2).toMatchObject({ qty: 5, avgCost: 200, sellPrice: 150, pnlInr: -250, pnlPct: -0.25, term: "short" });
  });

  it("FY boundary: 31 Mar is the previous FY, 1 Apr the next", () => {
    expect(view({ fy: "2025-26" }).rows.map((r) => r.id)).toEqual([S1]);
    expect(view({ fy: "2026-27" }).rows.map((r) => r.id)).toEqual([T1, U2, S2]);
    expect(view({ fy: "all" }).rows.map((r) => r.id)).toEqual([T1, U2, S2, S1]);
  });

  it("default FY is the one containing today in IST, around midnight", () => {
    // 31 Mar 23:45 IST vs 1 Apr 00:15 IST (both still 31 Mar in UTC).
    expect(view({}, owner, new Date("2026-03-31T18:15:00Z")).fy).toBe("2025-26");
    expect(view({}, owner, new Date("2026-03-31T18:45:00Z")).fy).toBe("2026-27");
    // Unknown values fall back to the default.
    expect(view({ fy: "2026-28" }).fy).toBe("2026-27");
    expect(view({ fy: "junk" }).fy).toBe("2026-27");
  });

  it("lists FYs with sells plus the current one, newest first; ledgerSince is the first live event", () => {
    const v = view({}, owner, new Date("2027-05-01T06:30:00Z"));
    expect(v.fy).toBe("2027-28");
    expect(v.fys).toEqual(["2027-28", "2026-27", "2025-26"]);
    expect(v.rows).toEqual([]);
    expect(v.summary).toMatchObject({ sells: 0, netInr: 0, winRate: null, netPct: null });
    expect(v.ledgerSince).toBe("2025-01-10");
  });

  it("filters by market and outcome", () => {
    expect(view({ market: "us" }).rows.map((r) => r.id)).toEqual([U2]);
    // Markets with sells ignore the filters: the page hides the India/US toggle when there is one.
    expect(view({ market: "us" }).markets).toEqual(["IN", "US"]);
    expect(view({ market: "in" }).rows.map((r) => r.id)).toEqual([T1, S2]);
    expect(view({ outcome: "profit" }).rows.map((r) => r.id)).toEqual([T1, U2]);
    expect(view({ outcome: "loss" }).rows.map((r) => r.id)).toEqual([S2]);
  });

  it("converts a USD sell with each side's FX rate", () => {
    const u2 = view().rows.find((r) => r.id === U2)!;
    expect(u2).toMatchObject({ currency: "USD", market: "US", proceedsNative: 250, costNative: 200, pnlNative: 50 });
    expect(u2.proceedsInr).toBeCloseTo(250 * 85);
    expect(u2.costInr).toBeCloseTo(200 * 84);
    expect(u2.pnlInr).toBeCloseTo(4450);
    expect(u2.pnlPct).toBeCloseTo(4450 / 16800);
  });

  it("excludes superseded sells; shares from an opening have approximate cost and unknown term", () => {
    const rows = view().rows.filter((r) => r.instrumentId === "TCS");
    expect(rows.map((r) => r.id)).toEqual([T1]);
    expect(rows[0]).toMatchObject({ pnlInr: 200, fills: 1, approxCost: true, term: "unknown", holdingDays: null, executedAt: "2026-11-20T10:00:00+05:30" });
    expect(view().rows.find((r) => r.id === S2)).toMatchObject({ approxCost: false, term: "short" });
  });

  it("groups same-day partial fills into one row", () => {
    const qtys = [1, 1, 1, 1, 100, 28, 9];
    const inp: TradesInputs = {
      events: [
        ev({ id: "ab", type: "buy", date: "2026-11-10", qty: 150, price: 300 }),
        ...qtys.map((q, n) => ev({ id: `f${n}`, type: "sell", date: "2026-11-17", qty: q, price: 354.15, executedAt: `2026-11-17T10:0${n}:00+05:30` })),
        ev({ id: "f7", type: "sell", date: "2026-11-17", qty: 9, price: 354.05, executedAt: "2026-11-17T09:59:00+05:30" }),
      ],
      supersessions: [],
      instruments: INSTRUMENTS,
    };
    const v = view({}, owner, NOW, inp);
    expect(v.rows).toHaveLength(1);
    const [r] = v.rows;
    expect(r).toMatchObject({ id: "INFY:2026-11-17", fills: 8, qty: 150, avgCost: 300, holdingDays: 7, term: "short", executedAt: "2026-11-17T09:59:00+05:30" });
    expect(r.pnlInr).toBeCloseTo(141 * 54.15 + 9 * 54.05);
    expect(r.sellPrice).toBeCloseTo((141 * 354.15 + 9 * 354.05) / 150);
    expect(v.summary).toMatchObject({ sells: 1, winners: 1, winRate: 1 });
    expect(v.stocks[0].sells).toBe(1);
  });

  it("short vs long uses 12 months for India and 24 for US", () => {
    const inp: TradesInputs = {
      events: [
        ev({ id: "ib", type: "buy", date: "2024-01-01", qty: 5, price: 100 }),
        ev({ id: "is", type: "sell", date: "2025-06-01", qty: 5, price: 120 }),
        ev({ id: "ub", instrumentId: "AAPL", type: "buy", date: "2024-01-01", qty: 5, price: 100, currency: "USD", fxRateInr: 83 }),
        ev({ id: "us", instrumentId: "AAPL", type: "sell", date: "2025-06-01", qty: 5, price: 120, currency: "USD", fxRateInr: 86 }),
      ],
      supersessions: [],
      instruments: INSTRUMENTS,
    };
    const v = view({ fy: "all" }, owner, NOW, inp);
    expect(v.rows.find((r) => r.id === "INFY:2025-06-01")!.term).toBe("long");
    expect(v.rows.find((r) => r.id === "AAPL:2025-06-01")!.term).toBe("short");
    expect(v.summary.longTermInr).toBeCloseTo(100);
    expect(v.summary.shortTermInr).toBeCloseTo(5 * 120 * 86 - 5 * 100 * 83);
  });

  it("aggregates: net, gross profit and loss, win rate, short vs long term", () => {
    expect(view().summary).toMatchObject({ netInr: 4400, grossProfitInr: 4650, grossLossInr: -250, sells: 3, winners: 2, losers: 1 });
    expect(view().summary.winRate).toBeCloseTo(2 / 3);
    // TCS (+200, from an opening) is in neither bucket.
    expect(view().summary.shortTermInr).toBeCloseTo(4200);
    expect(view().summary.longTermInr).toBe(0);
    expect(view().summary.unknownTermInr).toBeCloseTo(200);
    // The mixed sell splits: 10 × (300 − 100) long, 5 × (300 − 200) short.
    const all = view({ fy: "all" }).summary;
    expect(all.longTermInr).toBeCloseTo(2000);
    expect(all.shortTermInr).toBeCloseTo(4700);
    expect(all.unknownTermInr).toBeCloseTo(200);
    expect(all.netInr).toBeCloseTo(6900);
    expect(all.netPct).toBeCloseTo(6900 / (2000 + 1000 + 16800 + 4000));
  });

  it("rolls up per stock, biggest P&L first", () => {
    const stocks = view({ fy: "all" }).stocks;
    expect(stocks.map((s) => s.instrumentId)).toEqual(["AAPL", "INFY", "TCS"]);
    expect(stocks[1]).toMatchObject({ sells: 2, qty: 20, proceedsInr: 5250, costInr: 3000, pnlInr: 2250, pnlPct: 0.75, lastSellDate: "2026-04-01" });
  });

  it("hide-amounts drops qty and money but keeps percentages, prices, dates, counts and term", () => {
    const v = view({ fy: "all" }, hidden);
    expect(v.amountsHidden).toBe(true);
    const s1 = v.rows.find((r) => r.id === S1)!;
    for (const k of ["qty", "proceedsNative", "proceedsInr", "costNative", "costInr", "pnlNative", "pnlInr"]) expect(s1).not.toHaveProperty(k);
    expect(s1).toMatchObject({ symbol: "INFY", date: "2026-03-31", term: "mixed", sellPrice: 300, pnlPct: 1.25 });
    for (const k of ["qty", "proceedsInr", "costInr", "pnlInr"]) expect(v.stocks[0]).not.toHaveProperty(k);
    expect(v.stocks[0]).toHaveProperty("pnlPct");
    for (const k of ["netInr", "grossProfitInr", "grossLossInr", "shortTermInr", "longTermInr", "unknownTermInr"]) expect(v.summary).not.toHaveProperty(k);
    expect(v.summary).toMatchObject({ sells: 4, winners: 3, losers: 1 });
    expect(v.summary.netPct).toBeCloseTo(6900 / 23800);
  });
});
