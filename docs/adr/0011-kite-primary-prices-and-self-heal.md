# 0011. Kite as primary price source for IN; pages self-heal the Kite session

- Status: Accepted (amends [0010](0010-on-demand-live-prices.md) and [0006](0006-prices-from-db-yahoo-primary.md): Kite, not Yahoo, prices IN instruments first; amends [0008](0008-cron-github-actions.md): renders during NSE hours also start Kite jobs)
- Date: 2026-11-17

## Context

Checked against live data on 2026-11-17, the dashboard disagreed with the Kite app:

- Yahoo's daily series for NSE has no bar for Monday 2026-11-16 (bars go 11-13 → 11-17). `prevCloseBefore()` therefore returns Friday's close, and Day's P&L was wrong for 13 of 31 holdings, by 1-5%. Yahoo LTPs can also lag Kite's.
- GitHub Actions scheduled workflows (0008) ran hours late or not at all: `kite-login` did not run that morning, the Kite session (reset at 06:00 IST) was dead, and no `kite-sync` ran all day. 0010's Kite LTP fallback was useless with no session, and only ever covered Yahoo misses anyway.

The owner is the one looking at the dashboard during market hours, so a page view is a reliable trigger even when the scheduler is not.

## Options considered

1. Keep Yahoo primary, fix the previous close with Yahoo `quoteSummary` `regularMarketPreviousClose`: one more Yahoo endpoint (crumb + cookie), still Yahoo's data, and does nothing for lagging LTPs or the dead session.
2. Scrape Google Finance: no API, fragile HTML, ToS risk, and still no fix for the session.
3. Kite `market ohlc` first for IN (last price + `ohlc.close`, the previous session close, straight from the exchange feed the owner compares against), Yahoo for what Kite misses and for US; plus a page-triggered self-heal of the Kite session and sync.

## Decision

Option 3.

- `getOhlc` (`src/lib/mcp/kite/tools.ts`) uses the allow-listed `market`/`ohlc` mode. `refreshLatest` takes an optional `primary` quote source, asked before Yahoo; instruments it prices skip Yahoo and are written with `source = 'mcp'` and their previous close (a null close keeps the stored one). The existing `fallback` still gets what both miss. `kiteQuotes` (`src/lib/market/live.ts`) is that primary for `ensureFresh` and the `prices-intraday` job; it returns an empty map when Kite is not connected, the token has expired, or any call fails, so Yahoo carries on. Kite LTP (`kiteLtp`, `getLtp`) is removed: it needed the same session as OHLC and gave less.
- Self-heal: while NSE is open, a render whose `ensureFresh` set contains IN instruments schedules, in `after()`, a check (`kiteHealAction`, a pure function): session unusable (not `connected`, token expired, or no completed `kite-login` or `kite-sync` since today's 06:00 IST reset) → run `kite-login` (which chains `kite-sync`); otherwise last completed `kite-sync` older than 60 minutes → run `kite-sync`. Jobs go through `runJob`, so the overlap guard and `sync_runs` rows apply. Attempts are throttled across instances by a `settings` claim row (`kite_heal:kite-login` every 15 minutes, `kite_heal:kite-sync` every 10). Skipped outside a request and when no Kite credentials are stored. Never throws into the page.

## Consequences

- Day's P&L for IN holdings follows Kite's previous close, so a missing Yahoo bar no longer shifts it. When Kite is down or the session is dead, prices fall back to Yahoo exactly as before (0010), including its gaps.
- Kite MCP load: one `ohlc` call per refresh of a set (Kite Connect accepts up to 1000 instruments per OHLC request; we page at 500, the MCP page size, so 31 holdings is one call), at most one refresh per set per 15 s across instances (0010's claim), plus the intraday cron. Self-heal adds at most one login per 15 minutes and one sync per 10 minutes, only during NSE hours.
- Kite's OHLC carries no timestamp, so Kite rows are stamped with the fetch time. After the close `ohlc.close` may roll to today's close; prices only refresh while the market is open, so this is not hit in normal use.
- A page view during market hours can start a headless login in the background. A wrong stored credential gets retried every 15 minutes (marking the connection `login_failed`) until fixed in Settings.
- Each IN render during market hours costs three small queries in `after()` (connection, last login, last sync) to decide. Revisit if render volume grows.
- The OHLC response shape is taken from Kite Connect's documentation, not a live MCP capture; the parser treats everything except `last_price` as optional. Capture a real response and replace the hand-written fixture when possible.
- GitHub cron stays (0008) for times nobody is looking; it is no longer the only thing that keeps the session alive during the day.
