import { HandCoinsIcon } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { EmptyState } from "@/components/empty-state";
import { Dash, Delta, formatDate, formatHeld, formatPercent, formatQty, Money } from "@/components/money";
import { PageHeader } from "@/components/page-header";
import { Stat, Tag, Ticker } from "@/components/panel";
import { Segmented } from "@/components/segmented";
import { type Column, DataTable, type SortDir } from "@/components/tables/data-table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  fyLabel,
  fyOf,
  getRealisedView,
  type OutcomeFilter,
  type RealisedRowDto,
  type RealisedStockDto,
  type RealisedSummaryDto,
  type Term,
} from "@/lib/views/realised";
import type { MarketFilter } from "@/lib/views/trades";

// Filters and the by-stock sort live in the URL (?fy=2025-26|all&market=in|us&outcome=profit|loss&sort=&dir=).
// Defaults (current FY, all, all, P&L desc) are omitted from links.
type State = { fy: string; market: MarketFilter; outcome: OutcomeFilter; sort: string; dir: SortDir };

export default function RealisedPage({ searchParams }: PageProps<"/realised">) {
  return (
    <Suspense fallback={<RealisedSkeleton />}>
      <Realised searchParams={searchParams} />
    </Suspense>
  );
}

const TERM: Record<Exclude<Term, "unknown">, { label: string; tone: "neutral" | "brand" }> = {
  short: { label: "Short", tone: "neutral" },
  long: { label: "Long", tone: "brand" },
  mixed: { label: "Mixed", tone: "neutral" },
};

/** Shares from an opening (first sync) have no known buy date: a faint dash, no tag. */
function TermTag({ term }: { term: Term }) {
  if (term === "unknown") return <Dash label="Term unknown" />;
  return <Tag tone={TERM[term].tone}>{TERM[term].label}</Tag>;
}
const Held = ({ days }: { days: number | null }) => (days == null ? <Dash label="Holding period unknown" /> : <>{formatHeld(days)}</>);

async function Realised({ searchParams }: { searchParams: PageProps<"/realised">["searchParams"] }) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const m = one("market");
  const o = one("outcome");
  const v = await getRealisedView({
    fy: one("fy"),
    market: m === "in" || m === "us" ? m : "all",
    outcome: o === "profit" || o === "loss" ? o : "all",
  });
  const hidden = v.amountsHidden;

  const SORTS: Record<string, (r: RealisedStockDto) => number | string | null | undefined> = {
    symbol: (r) => r.symbol,
    sells: (r) => r.sells,
    proceeds: (r) => r.proceedsInr,
    cost: (r) => r.costInr,
    pnl: hidden ? (r) => r.pnlPct : (r) => r.pnlInr,
    last: (r) => r.lastSellDate,
  };
  const sort = one("sort");
  const s: State = {
    fy: v.fy,
    market: v.market,
    outcome: v.outcome,
    sort: sort && sort in SORTS && !(hidden && (sort === "proceeds" || sort === "cost")) ? sort : "pnl",
    dir: one("dir") === "asc" ? "asc" : "desc",
  };
  const href = (n: Partial<State>) => {
    const x = { ...s, ...n };
    const q = new URLSearchParams();
    if (x.fy !== v.currentFy) q.set("fy", x.fy);
    if (x.market !== "all") q.set("market", x.market);
    if (x.outcome !== "all") q.set("outcome", x.outcome);
    if (x.sort !== "pnl") q.set("sort", x.sort);
    if (x.dir !== "desc") q.set("dir", x.dir);
    const qs = q.toString();
    return qs ? `/realised?${qs}` : "/realised";
  };

  const key = SORTS[s.sort];
  const stocks = [...v.stocks].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1; // missing last
    const c = typeof x === "string" ? x.localeCompare(y as string) : x - (y as number);
    return s.dir === "asc" ? c : -c;
  });

  const label = fyLabel(v.fy);
  // Coverage caveat only when the ledger starts inside the selected period.
  const coverage = v.ledgerSince && (v.fy === "all" || fyOf(v.ledgerSince) === v.fy) ? `Trades since ${formatDate(v.ledgerSince)}` : null;
  const which = `${v.outcome === "profit" ? "profitable " : v.outcome === "loss" ? "losing " : ""}${v.market === "in" ? "India " : v.market === "us" ? "US " : ""}`;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Realised P&L"
        meta={coverage ? `${label} · ${coverage}` : label}
        actions={
          <>
            <Segmented
              label="Financial year"
              options={[...v.fys.map((fy) => ({ label: `FY ${fy}`, href: href({ fy }), active: s.fy === fy })), { label: "All", href: href({ fy: "all" }), active: s.fy === "all" }]}
            />
            {/* One market traded: the filter would only offer an empty view. */}
            {(v.markets.length > 1 || s.market !== "all") && (
              <Segmented
                label="Market"
              options={(
                [
                  ["all", "All"],
                  ["in", "India"],
                  ["us", "US"],
                ] as const
              ).map(([k, l]) => ({ label: l, href: href({ market: k }), active: s.market === k }))}
              />
            )}
            <Segmented
              label="Outcome"
              options={(
                [
                  ["all", "All"],
                  ["profit", "Profit"],
                  ["loss", "Loss"],
                ] as const
              ).map(([k, l]) => ({ label: l, href: href({ outcome: k }), active: s.outcome === k }))}
            />
          </>
        }
      />

      {v.rows.length === 0 ? (
        <EmptyState icon={HandCoinsIcon} title={v.fy === "all" ? `No ${which}sells yet` : `No ${which}sells in ${label}`} />
      ) : (
        <>
          <SummaryStrip s={v.summary} hidden={hidden} />

          <section aria-labelledby="by-stock" className="flex flex-col gap-3">
            <h2 id="by-stock" className="text-sm font-semibold">
              By stock
            </h2>
            <DataTable
              caption="Realised P&L by stock"
              columns={stockColumns(hidden)}
              rows={stocks}
              rowKey={(r) => r.instrumentId}
              sort={{ key: s.sort, dir: s.dir }}
              hrefFor={(k, d) => href({ sort: k, dir: d })}
              mobileRow={(r) => <StockMobileRow r={r} hidden={hidden} />}
            />
          </section>

          <section aria-labelledby="sells" className="flex flex-col gap-3">
            <h2 id="sells" className="text-sm font-semibold">
              Sells
            </h2>
            <DataTable
              caption="Sells"
              columns={sellColumns(hidden, v.rows.some((r) => r.term !== "unknown"))}
              rows={v.rows}
              rowKey={(r) => r.id}
              sort={{ key: "date", dir: "desc" }}
              hrefFor={() => href({})}
              mobileRow={(r) => <SellMobileRow r={r} hidden={hidden} />}
            />
          </section>

          {v.rows.some((r) => r.approxCost || r.term === "unknown") && (
            <p className="text-xs text-faint">Shares held before the first sync use Kite&apos;s average price; their holding period is unknown.</p>
          )}
        </>
      )}
    </div>
  );
}

function SummaryStrip({ s, hidden }: { s: RealisedSummaryDto; hidden: boolean }) {
  const big = "text-xl font-semibold tracking-[-0.02em]";
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-y py-4 sm:grid-cols-5">
      <Stat label="Net realised" className="col-span-2 sm:col-span-1">
        {hidden ? (
          <Delta value={s.netPct} className={big} />
        ) : (
          <span className="flex flex-wrap items-baseline gap-x-2">
            <Delta value={s.netInr} kind="money" className={big} />
            <Delta value={s.netPct} className="text-[13px] font-medium" />
          </span>
        )}
      </Stat>
      {!hidden && (
        <>
          <Stat label="Gross profit">
            <Delta value={s.grossProfitInr} kind="money" />
          </Stat>
          <Stat label="Gross loss">
            <Delta value={s.grossLossInr} kind="money" />
          </Stat>
        </>
      )}
      <Stat label="Sells">
        <span className="flex flex-wrap items-baseline gap-x-2">
          {s.sells}
          {s.winRate != null && <span className="text-xs font-normal text-muted-foreground">{formatPercent(s.winRate, 0)} win rate</span>}
        </span>
      </Stat>
      {/* Only once some sell has a known holding period: all-unknown would read as ₹0 / ₹0. */}
      {!hidden && (!!s.shortTermInr || !!s.longTermInr) && (
        <Stat label="Short / long term">
          <span className="flex flex-wrap items-baseline gap-x-1.5">
            <Delta value={s.shortTermInr} kind="money" />
            <span className="font-normal text-faint">/</span>
            <Delta value={s.longTermInr} kind="money" />
          </span>
          {!!s.unknownTermInr && (
            <span className="mt-0.5 block text-xs font-normal text-faint">
              Term unknown <Delta value={s.unknownTermInr} kind="money" className="text-faint" />
            </span>
          )}
        </Stat>
      )}
    </dl>
  );
}

function InstrumentLink({ id, symbol, name }: { id: string; symbol: string; name: string }) {
  return (
    <Link
      href={`/symbol/${id}`}
      className="group/i -my-1 flex max-w-64 min-w-0 rounded-md py-1 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      <Ticker symbol={symbol} name={name} className="group-hover/i:[&>span:first-child]:text-brand" />
    </Link>
  );
}

/** INR P&L with the percent under it; percent only for hide-amounts viewers. */
function Pnl({ inr, pct, hidden }: { inr: number | undefined; pct: number | null; hidden: boolean }) {
  if (hidden) return <Delta value={pct} />;
  return (
    <span className="inline-flex flex-col items-end">
      <Delta value={inr} kind="money" className="font-medium" />
      <Delta value={pct} className="text-xs" />
    </span>
  );
}

function stockColumns(hidden: boolean): Column<RealisedStockDto>[] {
  const num = (c: Omit<Column<RealisedStockDto>, "align">): Column<RealisedStockDto> => ({ ...c, align: "right" });
  return [
    {
      key: "symbol",
      header: "Instrument",
      sortable: true,
      firstDir: "asc",
      mobileSort: true,
      className: "min-w-48",
      cell: (r) => <InstrumentLink id={r.instrumentId} symbol={r.symbol} name={r.name} />,
    },
    num({ key: "sells", header: "Sells", sortable: true, cell: (r) => r.sells }),
    ...(hidden
      ? []
      : [
          num({ key: "qty", header: "Qty sold", cell: (r) => formatQty(r.qty ?? 0) }),
          num({ key: "proceeds", header: "Proceeds", sortable: true, cell: (r) => <Money value={r.proceedsInr} /> }),
          num({ key: "cost", header: "Cost", sortable: true, cell: (r) => <Money value={r.costInr} /> }),
        ]),
    num({ key: "pnl", header: "P&L", sortable: true, mobileSort: true, cell: (r) => <Pnl inr={r.pnlInr} pct={r.pnlPct} hidden={hidden} /> }),
    num({
      key: "last",
      header: "Last sell",
      sortable: true,
      mobileSort: true,
      cell: (r) => <span className="text-muted-foreground">{formatDate(r.lastSellDate)}</span>,
    }),
  ];
}

/** Held and Term only when some sell has a known holding period, else two columns of dashes. */
function sellColumns(hidden: boolean, withTerm: boolean): Column<RealisedRowDto>[] {
  const num = (c: Omit<Column<RealisedRowDto>, "align">): Column<RealisedRowDto> => ({ ...c, align: "right" });
  return [
    { key: "date", header: "Date", className: "w-28 whitespace-nowrap", cell: (r) => <span className="num text-muted-foreground">{formatDate(r.date)}</span> },
    { key: "symbol", header: "Instrument", className: "min-w-48", cell: (r) => <InstrumentLink id={r.instrumentId} symbol={r.symbol} name={r.name} /> },
    ...(hidden
      ? []
      : [
          num({
            key: "qty",
            header: "Qty",
            cell: (r) => (
              <>
                {formatQty(r.qty ?? 0)}
                {r.fills > 1 && <span className="block text-[11px] text-faint">{r.fills} fills</span>}
              </>
            ),
          }),
        ]),
    num({ key: "avg", header: "Avg cost", cell: (r) => <Money value={r.avgCost} currency={r.currency} decimals={2} /> }),
    num({ key: "price", header: "Sell price", cell: (r) => <Money value={r.sellPrice} currency={r.currency} decimals={2} /> }),
    num({ key: "pnl", header: "P&L", cell: (r) => <Pnl inr={r.pnlInr} pct={r.pnlPct} hidden={hidden} /> }),
    ...(withTerm
      ? [
          num({ key: "held", header: "Held", cell: (r) => <span className="text-muted-foreground"><Held days={r.holdingDays} /></span> }),
          num({ key: "term", header: "Term", cell: (r) => <TermTag term={r.term} /> }),
        ]
      : []),
  ];
}

function StockMobileRow({ r, hidden }: { r: RealisedStockDto; hidden: boolean }) {
  return (
    <Link href={`/symbol/${r.instrumentId}`} className="flex flex-col gap-1.5 px-4 py-3 active:bg-muted/60">
      <div className="flex items-start justify-between gap-4">
        <Ticker symbol={r.symbol} name={r.name} />
        <span className="shrink-0 text-right text-[13px]">
          <Pnl inr={r.pnlInr} pct={r.pnlPct} hidden={hidden} />
        </span>
      </div>
      <div className="num flex items-baseline justify-between gap-4 text-xs text-faint">
        <span className="truncate">
          {r.sells} {r.sells === 1 ? "sell" : "sells"}
          {r.qty != null && <>, {formatQty(r.qty)} sold</>}
        </span>
        <span className="shrink-0">Last {formatDate(r.lastSellDate)}</span>
      </div>
    </Link>
  );
}

function SellMobileRow({ r, hidden }: { r: RealisedRowDto; hidden: boolean }) {
  return (
    <Link href={`/symbol/${r.instrumentId}`} className="flex flex-col gap-1.5 px-4 py-3 active:bg-muted/60">
      <div className="flex items-start justify-between gap-4">
        <Ticker symbol={r.symbol} name={r.name} />
        <span className="shrink-0 text-right text-[13px]">
          <Pnl inr={r.pnlInr} pct={r.pnlPct} hidden={hidden} />
        </span>
      </div>
      <div className="num flex items-center justify-between gap-4 text-xs text-faint">
        <span className="truncate">
          {formatDate(r.date)}, {r.qty != null ? `${formatQty(r.qty)} × ` : "at "}
          <Money value={r.sellPrice} currency={r.currency} decimals={2} />
          {r.fills > 1 && `, ${r.fills} fills`}
        </span>
        {r.term !== "unknown" && (
          <span className="flex shrink-0 items-center gap-2">
            <Held days={r.holdingDays} />
            <TermTag term={r.term} />
          </span>
        )}
      </div>
    </Link>
  );
}

function RealisedSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading realised P&L">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-36" />
          <Skeleton className="h-3.5 w-48" />
        </div>
        <Skeleton className="h-8 w-96 max-w-full" />
      </div>
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-y py-4 sm:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex flex-col gap-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-5 w-28" />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-px overflow-hidden rounded-lg border">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-13 rounded-none" />
        ))}
      </div>
    </div>
  );
}
