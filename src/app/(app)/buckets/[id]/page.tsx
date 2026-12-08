import { LayersIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BenchmarkChart } from "@/components/charts/benchmark-chart";
import { BucketSwatch } from "@/components/chip";
import { EmptyState } from "@/components/empty-state";
import {
  type Ccy,
  Dash,
  Delta,
  formatDate,
  formatMoney,
  formatQty,
  Money,
} from "@/components/money";
import { Panel, PanelHeader, Stat, Tag, Ticker } from "@/components/panel";
import { type Column, DataTable } from "@/components/tables/data-table";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ViewTabs } from "@/components/view-tabs";
import {
  type BucketChart,
  type BucketDetail,
  getBucketDetailView,
} from "@/lib/views/buckets";
import {
  AddMembers,
  AddStocks,
  BucketMenu,
  RemoveMember,
  Unfollow,
} from "../controls";
import { AlphaFigure, headline, XirrFigure } from "../figures";

/** A row of the Holding or Paper tab. */
type Position = {
  id: string;
  instrumentId: string;
  symbol: string;
  name: string;
  currency: Ccy;
  since: string;
  /** Absent: hidden amounts; null: not applicable (paper). */
  qty?: number | null;
  /** Paper: price when added. */
  avgCost: number | null;
  price: number | null;
  valueInr?: number | null;
  /** Holding: unrealised only (booked profit sits in Booked). */
  pnlInr?: number | null;
  pnlPct: number | null;
  skipped: string | null;
  canRemove: boolean;
  label: string;
};

type Figure = { inr?: number; pct: number | null };
type ActivityRow = BucketDetail["activity"][number];

export default function BucketPage({ params }: PageProps<"/buckets/[id]">) {
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <Bucket params={params} />
    </Suspense>
  );
}

async function Bucket({
  params,
}: {
  params: PageProps<"/buckets/[id]">["params"];
}) {
  const { id } = await params;
  const b = await getBucketDetailView(id);
  if (!b) notFound();
  const empty =
    b.realMembers.length === 0 &&
    b.paperMembers.length === 0 &&
    b.followed.length === 0;
  const hasMoney =
    b.real.count + b.real.unpriced > 0 || b.paperMembers.length > 0;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-1">
        <Link
          href="/buckets"
          className="inline-flex min-h-10 w-fit items-center text-xs text-faint hover:text-foreground md:min-h-0"
        >
          Buckets
        </Link>
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-[-0.015em]">
              <BucketSwatch color={b.color} className="size-3" />
              <span className="min-w-0 break-words">{b.name}</span>
            </h1>
            {b.description && (
              <p className="max-w-prose text-xs text-faint">{b.description}</p>
            )}
          </div>
          <BucketMenu
            bucket={{
              id: b.id,
              name: b.name,
              description: b.description,
              color: b.color,
            }}
            canEdit={b.canEdit}
            canArchive={b.canArchive}
            members={b.canAddMember ? b.options : null}
          />
        </div>
      </div>

      {empty ? (
        <EmptyState
          icon={LayersIcon}
          title="Nothing in this bucket yet"
          className="flex-row items-center gap-3 py-6"
          action={
            b.canAddMember && (
              <div className="ml-auto flex gap-2">
                <AddMembers
                  bucketId={b.id}
                  lots={b.options.lots}
                  watch={b.options.watch}
                >
                  <Button variant="outline" className="h-10 md:h-8">
                    Add members
                  </Button>
                </AddMembers>
                <AddStocks bucketId={b.id}>
                  <Button className="h-10 md:h-8">
                    <PlusIcon aria-hidden />
                    Add stocks
                  </Button>
                </AddStocks>
              </div>
            )
          }
        />
      ) : (
        <>
          {hasMoney && <Summary b={b} />}
          {b.followed.length > 0 && <Stocks b={b} />}
          <Positions b={b} />
          {b.chart && <ChartPanel chart={b.chart} />}
        </>
      )}
    </div>
  );
}

/** INR with its % beside it; % only for hide-amounts viewers. */
function PnlFigure({ f, hidden }: { f: Figure; hidden: boolean }) {
  if (hidden) return <Delta value={f.pct} />;
  return (
    <span className="flex flex-wrap items-baseline gap-x-2">
      <Delta value={f.inr} kind="money" />
      <Delta value={f.pct} className="text-xs font-medium" />
    </span>
  );
}

function Summary({ b }: { b: BucketDetail }) {
  const r = b.real;
  const hasReal = r.count + r.unpriced > 0;
  const hidden = b.amountsHidden;
  const h = headline(b);
  return (
    <Panel aria-label="Summary">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 px-4 py-4 sm:grid-cols-3 lg:flex lg:flex-wrap lg:gap-x-12">
        {hasReal && !hidden && (
          <>
            <Stat label="Invested">
              <Money value={r.costInr} />
            </Stat>
            <Stat label="Current">
              <Money value={r.valueInr} />
            </Stat>
          </>
        )}
        {hasReal ? (
          <>
            <Stat label="Realised">
              <PnlFigure f={b.realized} hidden={hidden} />
            </Stat>
            <Stat label="Unrealised">
              <PnlFigure f={b.unrealized} hidden={hidden} />
            </Stat>
            {!hidden && !!r.dividendsNetInr && (
              <Stat label="Dividends">
                <Money value={r.dividendsNetInr} />
              </Stat>
            )}
            <Stat label="Total P&L">
              <PnlFigure f={b.total} hidden={hidden} />
            </Stat>
          </>
        ) : (
          <Stat label="Paper return">
            <Delta value={h.returnPct} />
          </Stat>
        )}
        <Stat label="XIRR">
          <XirrFigure {...h} />
        </Stat>
        {b.alpha.map((a) => (
          <Stat key={a.market} label={`Alpha vs ${a.label}`}>
            <AlphaFigure a={a} />
          </Stat>
        ))}
        {hasReal && b.paperMembers.length > 0 && (
          <Stat label="Paper return">
            <Delta value={b.paper.returnPct} />
          </Stat>
        )}
      </dl>
    </Panel>
  );
}

function Stocks({ b }: { b: BucketDetail }) {
  return (
    <section aria-labelledby="stocks" className="flex flex-col gap-3">
      <h2 id="stocks" className="text-sm font-semibold">
        Stocks{" "}
        <span className="num font-normal text-faint">{b.followed.length}</span>
      </h2>
      <ul className="flex flex-wrap gap-1.5">
        {b.followed.map((f) => (
          <li
            key={f.instrumentId}
            className="inline-flex items-center rounded-md border bg-card text-xs"
          >
            <Link
              href={`/symbol/${f.instrumentId}`}
              title={f.name}
              className={`inline-flex min-h-10 items-center pl-2.5 font-semibold tracking-[0.01em] hover:text-brand md:min-h-7 ${f.canUnfollow ? "" : "pr-2.5"}`}
            >
              {f.symbol}
            </Link>
            {f.canUnfollow && (
              <Unfollow
                bucketId={b.id}
                instrumentId={f.instrumentId}
                symbol={f.symbol}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function chartSummary(c: BucketChart) {
  const first = c.points[0];
  const last = c.points.at(-1)!;
  const fmt = (v: number) =>
    c.normalized ? v.toFixed(1) : formatMoney(v, "INR");
  const own = `From ${formatDate(first.date)} to ${formatDate(last.date)}, this bucket went from ${fmt(first.portfolio)} to ${fmt(last.portfolio)}.`;
  return c.benchmarkPending
    ? own
    : `${own} The same cash flows in ${c.benchmarkLabel} would be ${fmt(last.benchmark ?? 0)}.`;
}

function ChartPanel({ chart }: { chart: BucketChart }) {
  return (
    <Panel aria-labelledby="vs-index">
      <PanelHeader title={`vs ${chart.benchmarkLabel}`} id="vs-index">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-0.5 w-3 rounded-full bg-brand" />
          This bucket
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className="w-3 border-t-[1.5px] border-dashed border-faint"
          />
          {chart.benchmarkLabel}
          {chart.benchmarkPending && (
            <span className="text-faint">pending</span>
          )}
        </span>
        {chart.normalized && <span className="text-faint">per ₹100</span>}
      </PanelHeader>
      <p className="sr-only">{chartSummary(chart)}</p>
      <div className="px-2 pt-4 pb-2 sm:px-4">
        <BenchmarkChart
          points={chart.points}
          normalized={chart.normalized}
          benchmarkLabel={chart.benchmarkLabel}
        />
      </div>
    </Panel>
  );
}

/** Open positions: followed stocks still held (one row each), then explicit lots still open. */
function holdingRows(b: BucketDetail): Position[] {
  const stocks: Position[] = b.stocks
    .filter((m) => m.status === "holding")
    .map((m) => ({
      id: `stock:${m.instrumentId}`,
      instrumentId: m.instrumentId,
      symbol: m.symbol,
      name: m.name,
      currency: m.currency,
      since: m.since,
      qty: m.openQty,
      avgCost: m.avgCost,
      price: m.price,
      valueInr: m.valueInr,
      pnlInr: m.unrealizedInr,
      pnlPct: m.unrealizedPct,
      skipped: null,
      canRemove: false,
      label: m.symbol,
    }));
  const lots: Position[] = b.realMembers
    .filter((m) => m.status !== "sold")
    .map((m) => ({
      id: m.id,
      instrumentId: m.instrumentId,
      symbol: m.symbol,
      name: m.name,
      currency: m.currency,
      since: m.boughtOn,
      qty: m.openQty,
      avgCost: m.buyPrice,
      price: m.price,
      valueInr: m.valueInr,
      pnlInr: m.unrealizedInr,
      pnlPct: m.unrealizedPct,
      skipped: null,
      canRemove: m.canRemove,
      label: `${m.symbol} (${formatDate(m.boughtOn)})`,
    }));
  return [...stocks, ...lots];
}

function paperRows(b: BucketDetail): Position[] {
  return b.paperMembers.map((m) => ({
    id: m.id,
    instrumentId: m.instrumentId,
    symbol: m.symbol,
    name: m.name,
    currency: m.currency,
    since: m.addedOn,
    qty: null,
    avgCost: m.priceAtAdd,
    price: m.price,
    valueInr: null,
    pnlInr: null,
    pnlPct: m.skipped ? null : m.returnPct,
    skipped: m.skipped,
    canRemove: m.canRemove,
    label: `${m.symbol} (paper)`,
  }));
}

/** Holding first; Booked and the full Activity only when asked for. Empty tabs are left out. */
function Positions({ b }: { b: BucketDetail }) {
  const holding = holdingRows(b);
  const booked = b.activity.filter((a) => a.side === "sell");
  const paper = paperRows(b);
  const label = (text: string, n: number) => (
    <>
      {text} <span className="num text-faint">{n}</span>
    </>
  );
  return (
    <section aria-label="Positions">
      <ViewTabs
        label="Positions"
        tabs={[
          ...(holding.length
            ? [{ value: "holding", label: label("Holding", holding.length), content: <PositionTable b={b} rows={holding} /> }]
            : []),
          ...(booked.length
            ? [{ value: "booked", label: label("Booked", booked.length), content: <ActivityTable b={b} rows={booked} booked /> }]
            : []),
          ...(b.activity.length
            ? [{ value: "activity", label: label("Activity", b.activity.length), content: <ActivityTable b={b} rows={b.activity} /> }]
            : []),
          ...(paper.length
            ? [{ value: "paper", label: label("Paper", paper.length), content: <PositionTable b={b} rows={paper} paper /> }]
            : []),
        ]}
      />
    </section>
  );
}

function Pnl({ m, hidden, paper }: { m: Position; hidden: boolean; paper?: boolean }) {
  if (m.skipped) return <Dash label={`Not counted: ${m.skipped}`} />;
  if (hidden || paper) return <Delta value={m.pnlPct} />;
  return (
    <span className="inline-flex flex-col items-end">
      <Delta value={m.pnlInr} kind="money" />
      <Delta value={m.pnlPct} className="text-xs" />
    </span>
  );
}

function InstrumentLink({
  id,
  symbol,
  name,
}: {
  id: string;
  symbol: string;
  name: string;
}) {
  return (
    <Link
      href={`/symbol/${id}`}
      className="block w-fit max-w-64 underline-offset-4 hover:[&>span>span:first-child]:underline"
    >
      <Ticker symbol={symbol} name={name} />
    </Link>
  );
}

function PositionTable({
  b,
  rows,
  paper = false,
}: {
  b: BucketDetail;
  rows: Position[];
  paper?: boolean;
}) {
  const hidden = b.amountsHidden;
  const amounts = !hidden && !paper;
  const removable = rows.some((m) => m.canRemove);
  const remove = (m: Position) =>
    m.canRemove ? (
      <RemoveMember bucketId={b.id} memberId={m.id} label={m.label} />
    ) : null;
  const num = (c: Omit<Column<Position>, "align">): Column<Position> => ({
    ...c,
    align: "right",
  });
  const columns: Column<Position>[] = [
    {
      key: "symbol",
      header: "Instrument",
      cell: (m) => (
        <InstrumentLink id={m.instrumentId} symbol={m.symbol} name={m.name} />
      ),
    },
    {
      key: "since",
      header: paper ? "Added" : "Since",
      cell: (m) => (
        <span className="num whitespace-nowrap text-faint">
          {formatDate(m.since)}
        </span>
      ),
    },
    ...(amounts
      ? [
          num({
            key: "qty",
            header: "Qty",
            cell: (m) => (m.qty == null ? <Dash /> : formatQty(m.qty)),
          }),
        ]
      : []),
    num({
      key: "avg",
      header: paper ? "Added at" : "Avg cost",
      cell: (m) => (
        <Money value={m.avgCost} currency={m.currency} decimals={2} />
      ),
    }),
    num({
      key: "ltp",
      header: "LTP",
      cell: (m) =>
        m.price == null ? (
          <Dash label="No price" />
        ) : (
          <Money value={m.price} currency={m.currency} decimals={2} />
        ),
    }),
    ...(amounts
      ? [
          num({
            key: "value",
            header: "Current",
            cell: (m) => <Money value={m.valueInr} className="font-medium" />,
          }),
        ]
      : []),
    num({
      key: "pnl",
      header: paper ? "Return" : "Unrealised",
      cell: (m) => <Pnl m={m} hidden={hidden} paper={paper} />,
    }),
    ...(removable
      ? [
          {
            key: "remove",
            header: "",
            className: "w-10",
            cell: remove,
          } satisfies Column<Position>,
        ]
      : []),
  ];
  return (
    <DataTable
      caption={paper ? "Paper" : "Holding"}
      columns={columns}
      rows={rows}
      rowKey={(m) => m.id}
      sort={{ key: "", dir: "asc" }}
      hrefFor={() => `/buckets/${b.id}`}
      mobileRow={(m) => (
        <div className="flex items-center gap-1 py-3 pr-1 pl-4">
          <Link
            href={`/symbol/${m.instrumentId}`}
            className="flex min-w-0 flex-1 flex-col gap-1"
          >
            <span className="flex items-baseline justify-between gap-3">
              <span className="text-[13px] font-semibold tracking-[0.01em]">
                {m.symbol}
              </span>
              <span className="text-[13px] font-medium">
                {m.skipped || !amounts ? (
                  <Pnl m={m} hidden={hidden} paper={paper} />
                ) : (
                  <Delta value={m.pnlInr} kind="money" />
                )}
              </span>
            </span>
            <span className="flex items-baseline justify-between gap-3 text-xs text-faint">
              <span className="num">
                {amounts && m.qty != null ? (
                  <>
                    {formatQty(m.qty)} ×{" "}
                    <Money value={m.avgCost} currency={m.currency} decimals={2} />
                  </>
                ) : (
                  <>
                    {paper ? "Added" : "Since"} {formatDate(m.since)}
                  </>
                )}
              </span>
              {amounts ? (
                m.valueInr != null && <Money value={m.valueInr} />
              ) : (
                !m.skipped && <Delta value={m.pnlPct} />
              )}
            </span>
          </Link>
          {remove(m)}
        </div>
      )}
      footer={
        !paper &&
        b.real.unpriced > 0 && (
          <p className="text-xs text-faint">
            {b.real.unpriced} unpriced{" "}
            {b.real.unpriced === 1 ? "lot is" : "lots are"} left out of the
            totals.
          </p>
        )
      }
    />
  );
}

function SideTag({ side }: { side: ActivityRow["side"] }) {
  return (
    <Tag
      tone={side === "opening" ? "neutral" : side}
      className="w-16 justify-center"
    >
      {side === "buy" ? "Buy" : side === "sell" ? "Sell" : "Opening"}
    </Tag>
  );
}

/** Sells only: realised INR with its %, or % alone for hide-amounts viewers. */
function Realised({ a, hidden }: { a: ActivityRow; hidden: boolean }) {
  if (a.side !== "sell") return null;
  if (hidden) return <Delta value={a.realizedPct} />;
  return (
    <span className="inline-flex flex-col items-end">
      <Delta value={a.realizedInr} kind="money" />
      <Delta value={a.realizedPct} className="text-xs" />
    </span>
  );
}

/** Every trade, or (`booked`) only the sells with the profit they locked in. */
function ActivityTable({
  b,
  rows,
  booked = false,
}: {
  b: BucketDetail;
  rows: ActivityRow[];
  booked?: boolean;
}) {
  const hidden = b.amountsHidden;
  const num = (c: Omit<Column<ActivityRow>, "align">): Column<ActivityRow> => ({
    ...c,
    align: "right",
  });
  const columns: Column<ActivityRow>[] = [
    {
      key: "date",
      header: booked ? "Sold on" : "Date",
      cell: (a) => (
        <span className="num whitespace-nowrap text-muted-foreground">
          {formatDate(a.date)}
        </span>
      ),
    },
    ...(booked
      ? []
      : [
          {
            key: "side",
            header: "Side",
            cell: (a) => <SideTag side={a.side} />,
          } satisfies Column<ActivityRow>,
        ]),
    {
      key: "symbol",
      header: "Instrument",
      cell: (a) => (
        <InstrumentLink id={a.instrumentId} symbol={a.symbol} name={a.name} />
      ),
    },
    ...(hidden
      ? []
      : [
          num({
            key: "qty",
            header: "Qty",
            cell: (a) => (
              <>
                {formatQty(a.qty ?? 0)}
                {a.fills > 1 && (
                  <span className="block text-[11px] text-faint">
                    {a.fills} fills
                  </span>
                )}
              </>
            ),
          }),
        ]),
    num({
      key: "price",
      header: booked ? "Sold at" : "Price",
      cell: (a) => <Money value={a.price} currency={a.currency} decimals={2} />,
    }),
    ...(hidden
      ? []
      : [
          num({
            key: "value",
            header: booked ? "Sold for" : "Value",
            cell: (a) => (
              <Money value={a.value} currency={a.currency} decimals={2} />
            ),
          }),
        ]),
    num({
      key: "realised",
      header: "Realised",
      cell: (a) => <Realised a={a} hidden={hidden} />,
    }),
  ];
  return (
    <DataTable
      caption={booked ? "Booked" : "Activity"}
      columns={columns}
      rows={rows}
      rowKey={(a) => a.id}
      sort={{ key: "", dir: "desc" }}
      hrefFor={() => `/buckets/${b.id}`}
      mobileRow={(a) => (
        <Link
          href={`/symbol/${a.instrumentId}`}
          className="flex items-center justify-between gap-3 px-4 py-3"
        >
          <span className="flex min-w-0 items-center gap-3">
            {!booked && <SideTag side={a.side} />}
            <span className="flex min-w-0 flex-col">
              <span className="text-[13px] font-semibold tracking-[0.01em]">
                {a.symbol}
              </span>
              <span className="text-xs text-faint">{formatDate(a.date)}</span>
            </span>
          </span>
          <span className="flex flex-col items-end text-right text-[13px]">
            {a.side === "sell" ? (
              <Realised a={a} hidden={hidden} />
            ) : (
              !hidden && (
                <Money
                  value={a.value}
                  currency={a.currency}
                  decimals={2}
                  className="font-medium"
                />
              )
            )}
            <span className="num text-xs text-muted-foreground">
              {a.qty != null && <>{formatQty(a.qty)} × </>}
              <Money value={a.price} currency={a.currency} decimals={2} />
            </span>
          </span>
        </Link>
      )}
    />
  );
}

function DetailSkeleton() {
  return (
    <div
      className="flex flex-col gap-8"
      aria-busy="true"
      aria-label="Loading bucket"
    >
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3 w-14" />
        <Skeleton className="h-7 w-48" />
      </div>
      <Skeleton className="h-20 rounded-lg" />
      <Skeleton className="h-80 rounded-lg" />
      <div className="flex flex-col gap-px overflow-hidden rounded-lg border">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-13 rounded-none" />
        ))}
      </div>
    </div>
  );
}
