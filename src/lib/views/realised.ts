// Server-only view module: realised P&L, one row per instrument and trade date (Kite reports
// each partial fill as its own sell), matched FIFO against the lots it closed (replay stamps
// every closed portion with its sell event id).
// getRealisedView() resolves the actor; the pure buildRealisedView() does the math, the
// FY / market / outcome filters and the hide-amounts redaction.
import { type Actor, requireActor } from "@/lib/auth/access";
import { type FieldPolicy, type Redacted, redactForActor } from "@/lib/auth/redact";
import { liveEvents, replay } from "@/lib/ledger/lots";
import { isoInMarket } from "@/lib/ledger/queries";
import { isLongTerm } from "@/lib/returns/tax";
import type { Currency, ISODate, Market } from "@/lib/returns/types";
import { loadTradesInputs, type MarketFilter, type TradesInputs } from "./trades";

export type OutcomeFilter = "all" | "profit" | "loss";
export interface RealisedFilters {
  /** Indian FY "2026-27" or "all". Default: the FY containing today (IST). */
  fy?: string;
  market?: MarketFilter;
  outcome?: OutcomeFilter;
}

/** "unknown": some shares came from an opening (bootstrapped at the first sync; real buy date unknown). */
export type Term = "short" | "long" | "mixed" | "unknown";

export interface RealisedRow {
  /** `${instrumentId}:${date}`. */
  id: string;
  /** Trade date (IST for India, New York for US: one session's fills stay together). */
  date: ISODate;
  /** Earliest fill. */
  executedAt: string | null;
  /** Sell events (partial fills) in this row. */
  fills: number;
  instrumentId: string;
  symbol: string;
  name: string;
  market: Market;
  currency: Currency;
  qty: number;
  /** Per share, native. Prices, not amounts. */
  sellPrice: number;
  /** FIFO cost per share over the lots this sell closed, native. */
  avgCost: number;
  proceedsNative: number;
  proceedsInr: number;
  costNative: number;
  costInr: number;
  pnlNative: number;
  pnlInr: number;
  /** pnlInr / costInr; null at zero cost (bonus shares). */
  pnlPct: number | null;
  /** Qty-weighted days from each lot's open date to the sell; null when the term is unknown. */
  holdingDays: number | null;
  term: Term;
  /** A matched lot came from an approximate event (opening at Kite's average on the first sync). */
  approxCost: boolean;
}

export interface RealisedStock {
  instrumentId: string;
  symbol: string;
  name: string;
  market: Market;
  currency: Currency;
  sells: number;
  qty: number;
  proceedsInr: number;
  costInr: number;
  pnlInr: number;
  pnlPct: number | null;
  lastSellDate: ISODate;
}

export interface RealisedSummary {
  netInr: number;
  /** net / cost of the shares sold. */
  netPct: number | null;
  grossProfitInr: number;
  /** Zero or negative. */
  grossLossInr: number;
  sells: number;
  winners: number;
  losers: number;
  winRate: number | null;
  shortTermInr: number;
  longTermInr: number;
  /** P&L on shares from openings (real buy date unknown): in neither short nor long. */
  unknownTermInr: number;
}

export const REALISED_POLICY = [
  "qty",
  "proceedsNative",
  "proceedsInr",
  "costNative",
  "costInr",
  "pnlNative",
  "pnlInr",
] as const satisfies FieldPolicy<RealisedRow>;
export const REALISED_STOCK_POLICY = ["qty", "proceedsInr", "costInr", "pnlInr"] as const satisfies FieldPolicy<RealisedStock>;
export const REALISED_SUMMARY_POLICY = [
  "netInr",
  "grossProfitInr",
  "grossLossInr",
  "shortTermInr",
  "longTermInr",
  "unknownTermInr",
] as const satisfies FieldPolicy<RealisedSummary>;

export type RealisedRowDto = Redacted<RealisedRow, (typeof REALISED_POLICY)[number]>;
export type RealisedStockDto = Redacted<RealisedStock, (typeof REALISED_STOCK_POLICY)[number]>;
export type RealisedSummaryDto = Redacted<RealisedSummary, (typeof REALISED_SUMMARY_POLICY)[number]>;

export interface RealisedView {
  amountsHidden: boolean;
  /** Resolved filters. */
  fy: string;
  market: MarketFilter;
  outcome: OutcomeFilter;
  currentFy: string;
  /** FYs with sells plus the current one, newest first. */
  fys: string[];
  /** Markets with any sell, whatever the filters. */
  markets: ("IN" | "US")[];
  /** Earliest live ledger event: figures before it are missing. */
  ledgerSince: ISODate | null;
  /** Newest first. */
  rows: RealisedRowDto[];
  /** Biggest P&L first. */
  stocks: RealisedStockDto[];
  summary: RealisedSummaryDto;
}

/** Indian financial year (1 Apr to 31 Mar): "2026-03-31" → "2025-26", "2026-04-01" → "2026-27". */
export function fyOf(d: ISODate): string {
  const y = Number(d.slice(0, 4)) - (d.slice(5, 7) < "04" ? 1 : 0);
  return `${y}-${String((y + 1) % 100).padStart(2, "0")}`;
}
export const fyLabel = (fy: string) => (fy === "all" ? "All years" : `FY ${fy}`);
const isFy = (s: string) => /^\d{4}-\d{2}$/.test(s) && fyOf(`${s.slice(0, 4)}-04-01`) === s;

const DAY_MS = 86_400_000;
const daysBetween = (a: ISODate, b: ISODate) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

type Built = { row: RealisedRow; shortInr: number; longInr: number; unknownInr: number };

/**
 * Live sells with a matched cost basis, grouped per instrument and trade date. A sell clamped
 * to nothing (oversell) has no basis and no row.
 */
function buildSells(inputs: TradesInputs): Built[] {
  const byInst = new Map(inputs.instruments.map((i) => [i.id, i]));
  const byId = new Map(liveEvents(inputs.events, inputs.supersessions).map((e) => [e.id, e]));
  const { openLots, closedLots } = replay(inputs.events, inputs.supersessions);

  type Acc = {
    instrumentId: string;
    date: ISODate;
    fills: Set<string>;
    executedAt: string | null;
    qty: number;
    pN: number;
    pI: number;
    cN: number;
    cI: number;
    qtyDays: number;
    shortInr: number;
    longInr: number;
    unknownInr: number;
    short: boolean;
    long: boolean;
    unknown: boolean;
    approx: boolean;
  };
  const acc = new Map<string, Acc>();
  for (const l of [...openLots, ...closedLots])
    for (const c of l.closed) {
      const e = c.sellEventId ? byId.get(c.sellEventId) : undefined;
      if (!e) continue;
      const key = `${e.instrumentId}:${e.date}`;
      let a = acc.get(key);
      if (!a)
        acc.set(
          key,
          (a = { instrumentId: e.instrumentId, date: e.date, fills: new Set(), executedAt: null, qty: 0, pN: 0, pI: 0, cN: 0, cI: 0, qtyDays: 0, shortInr: 0, longInr: 0, unknownInr: 0, short: false, long: false, unknown: false, approx: false }),
        );
      a.fills.add(e.id);
      if (e.executedAt && (!a.executedAt || e.executedAt < a.executedAt)) a.executedAt = e.executedAt;
      const lotEvent = byId.get(l.eventId);
      const pN = c.qty * c.pricePerShare;
      const cN = c.qty * l.costPerShare;
      const pnlInr = pN * c.fxRate - cN * l.fxRateAtOpen;
      a.qty += c.qty;
      a.pN += pN;
      a.pI += pN * c.fxRate;
      a.cN += cN;
      a.cI += cN * l.fxRateAtOpen;
      a.qtyDays += c.qty * daysBetween(l.openDate, c.date);
      if (lotEvent?.type === "opening") {
        a.unknown = true;
        a.unknownInr += pnlInr;
      } else if (isLongTerm(l.openDate, l.market, c.date)) {
        a.long = true;
        a.longInr += pnlInr;
      } else {
        a.short = true;
        a.shortInr += pnlInr;
      }
      a.approx ||= lotEvent?.approximate ?? false;
    }

  return [...acc].flatMap(([id, a]): Built[] => {
    const i = byInst.get(a.instrumentId);
    if (!i) return [];
    const pnlInr = a.pI - a.cI;
    const row: RealisedRow = {
      id,
      date: a.date,
      executedAt: a.executedAt,
      fills: a.fills.size,
      instrumentId: i.id,
      symbol: i.symbol,
      name: i.name,
      market: i.market,
      currency: i.currency,
      qty: a.qty,
      sellPrice: a.pN / a.qty,
      avgCost: a.cN / a.qty,
      proceedsNative: a.pN,
      proceedsInr: a.pI,
      costNative: a.cN,
      costInr: a.cI,
      pnlNative: a.pN - a.cN,
      pnlInr,
      pnlPct: a.cI > 0 ? pnlInr / a.cI : null,
      holdingDays: a.unknown ? null : Math.round(a.qtyDays / a.qty),
      term: a.unknown ? "unknown" : a.long && a.short ? "mixed" : a.long ? "long" : "short",
      approxCost: a.approx,
    };
    return [{ row, shortInr: a.shortInr, longInr: a.longInr, unknownInr: a.unknownInr }];
  });
}

function rollup(rows: RealisedRow[]): RealisedStock[] {
  const by = new Map<string, RealisedStock>();
  for (const r of rows) {
    const s = by.get(r.instrumentId);
    if (!s) {
      const { instrumentId, symbol, name, market, currency, qty, proceedsInr, costInr, pnlInr, date } = r;
      by.set(instrumentId, { instrumentId, symbol, name, market, currency, sells: 1, qty, proceedsInr, costInr, pnlInr, pnlPct: null, lastSellDate: date });
      continue;
    }
    s.sells += 1;
    s.qty += r.qty;
    s.proceedsInr += r.proceedsInr;
    s.costInr += r.costInr;
    s.pnlInr += r.pnlInr;
    if (r.date > s.lastSellDate) s.lastSellDate = r.date;
  }
  return [...by.values()]
    .map((s) => ({ ...s, pnlPct: s.costInr > 0 ? s.pnlInr / s.costInr : null }))
    .sort((a, b) => b.pnlInr - a.pnlInr);
}

/** Pure. Sells newest first (same day: latest first fill first), filtered, summed and redacted for the actor. */
export function buildRealisedView(inputs: TradesInputs, actor: Actor, f: RealisedFilters, now: Date): RealisedView {
  const currentFy = fyOf(isoInMarket(now, "INR").slice(0, 10));
  const fy = f.fy && (f.fy === "all" || isFy(f.fy)) ? f.fy : currentFy;
  const market = f.market ?? "all";
  const outcome = f.outcome ?? "all";

  const all = buildSells(inputs);
  const picked = all
    .filter(({ row: r }) => {
      if (fy !== "all" && fyOf(r.date) !== fy) return false;
      if (market !== "all" && r.market !== market.toUpperCase()) return false;
      return outcome === "all" || (outcome === "profit" ? r.pnlInr > 0 : r.pnlInr < 0);
    })
    .sort((a, b) => b.row.date.localeCompare(a.row.date) || (b.row.executedAt ?? "").localeCompare(a.row.executedAt ?? ""));
  const rows = picked.map((b) => b.row);

  const netInr = sum(rows, (r) => r.pnlInr);
  const costInr = sum(rows, (r) => r.costInr);
  const winners = rows.filter((r) => r.pnlInr > 0).length;
  const summary: RealisedSummary = {
    netInr,
    netPct: costInr > 0 ? netInr / costInr : null,
    grossProfitInr: sum(rows, (r) => Math.max(r.pnlInr, 0)),
    grossLossInr: sum(rows, (r) => Math.min(r.pnlInr, 0)),
    sells: rows.length,
    winners,
    losers: rows.filter((r) => r.pnlInr < 0).length,
    winRate: rows.length ? winners / rows.length : null,
    shortTermInr: sum(picked, (b) => b.shortInr),
    longTermInr: sum(picked, (b) => b.longInr),
    unknownTermInr: sum(picked, (b) => b.unknownInr),
  };

  const live = liveEvents(inputs.events, inputs.supersessions);
  const ledgerSince = live.reduce<ISODate | null>((m, e) => (m == null || e.date < m ? e.date : m), null);
  const fys = [...new Set([currentFy, ...all.map((b) => fyOf(b.row.date))])].sort().reverse();

  return {
    amountsHidden: actor.hideAmounts,
    fy,
    market,
    outcome,
    currentFy,
    fys,
    markets: [...new Set(all.map((b) => b.row.market))].sort(),
    ledgerSince,
    rows: rows.map((r) => redactForActor(actor, r, REALISED_POLICY)),
    stocks: rollup(rows).map((s) => redactForActor(actor, s, REALISED_STOCK_POLICY)),
    summary: redactForActor(actor, summary, REALISED_SUMMARY_POLICY),
  };
}

export async function getRealisedView(filters: RealisedFilters = {}): Promise<RealisedView> {
  const actor = await requireActor();
  return buildRealisedView(await loadTradesInputs(), actor, filters, new Date());
}
