import { describe, expect, it } from "vitest";
import { dueJobs, isMarketOpen, isStale } from "./schedule";

const at = (iso: string) => new Date(iso);

describe("isMarketOpen", () => {
  it("NY follows DST", () => {
    expect(isMarketOpen("US", at("2026-11-11T14:45:00Z"))).toBe(true); // 09:45 EST
    expect(isMarketOpen("US", at("2026-11-11T13:45:00Z"))).toBe(false); // 08:45 EST
    expect(isMarketOpen("US", at("2026-07-15T13:45:00Z"))).toBe(true); // 09:45 EDT
    expect(isMarketOpen("US", at("2026-07-15T20:15:00Z"))).toBe(false); // 16:15 EDT
    expect(isMarketOpen("US", at("2026-11-11T20:45:00Z"))).toBe(true); // 15:45 EST
  });

  it("IST session 09:15–15:30", () => {
    expect(isMarketOpen("IN", at("2026-11-11T03:40:00Z"))).toBe(false); // 09:10
    expect(isMarketOpen("IN", at("2026-11-11T03:45:00Z"))).toBe(true); // 09:15
    expect(isMarketOpen("IN", at("2026-11-11T10:00:00Z"))).toBe(true); // 15:30
    expect(isMarketOpen("IN", at("2026-11-11T10:15:00Z"))).toBe(false); // 15:45
    expect(isMarketOpen("IN", at("2026-07-15T05:00:00Z"))).toBe(true); // no DST in IST
  });

  it("closed on weekends", () => {
    expect(isMarketOpen("IN", at("2026-11-14T05:00:00Z"))).toBe(false); // Sat
    expect(isMarketOpen("US", at("2026-11-15T15:00:00Z"))).toBe(false); // Sun
  });
});

describe("isStale", () => {
  const fridaySuccess = at("2026-11-13T02:35:00Z");

  it("Friday success stays fresh over the weekend", () => {
    expect(isStale("kite-login", fridaySuccess, at("2026-11-16T01:00:00Z"))).toBe(false); // Mon
    expect(isStale("kite-login", fridaySuccess, at("2026-11-16T03:30:00Z"))).toBe(false); // in grace
  });

  it("stale once a missed slot's grace has elapsed", () => {
    expect(isStale("kite-login", fridaySuccess, at("2026-11-16T04:01:00Z"))).toBe(true);
    expect(isStale("kite-login", fridaySuccess, at("2026-11-17T06:00:00Z"))).toBe(true); // Tue
  });

  it("missed earlier day is not masked by today's slot still in grace", () => {
    expect(isStale("kite-login", fridaySuccess, at("2026-11-17T02:40:00Z"))).toBe(true);
  });

  it("never-run job is stale; manual job never is", () => {
    expect(isStale("eod-in", null, at("2026-11-11T13:00:00Z"))).toBe(true);
    expect(isStale("backfill", null, at("2026-11-11T13:00:00Z"))).toBe(false);
  });

  it("kite-sync runs hourly through the NSE session", () => {
    // 09:05 UTC success covers the 09:00 slot until 10:00 + 90 min grace.
    expect(isStale("kite-sync", at("2026-11-11T09:05:00Z"), at("2026-11-11T10:20:00Z"))).toBe(false);
    // Last success 06:05 UTC: the 08:00 slot is past its grace at 09:40 → stale.
    expect(isStale("kite-sync", at("2026-11-11T06:05:00Z"), at("2026-11-11T09:40:00Z"))).toBe(true);
    // The 11:30 self-heal run covers the 10:15 slot.
    expect(isStale("kite-sync", at("2026-11-11T11:35:00Z"), at("2026-11-11T13:00:00Z"))).toBe(false);
  });

  it("prices-intraday has 5-minute NSE slots from 09:15 to 15:30 IST", () => {
    // 60 min grace: a 04:47 success covers the 04:45 slot until 05:45, the 04:55 slot makes it stale.
    expect(isStale("prices-intraday", at("2026-11-11T04:47:00Z"), at("2026-11-11T05:45:00Z"))).toBe(false);
    expect(isStale("prices-intraday", at("2026-11-11T04:47:00Z"), at("2026-11-11T05:55:00Z"))).toBe(true);
  });
});

describe("dueJobs (5-minute tick)", () => {
  it("08:00 IST runs the Kite login only", () => {
    expect(dueJobs(at("2026-11-17T02:30:05Z"))).toEqual(["kite-login"]);
  });
  it("09:30 IST runs the hourly sync and the 5-minute prices", () => {
    expect(dueJobs(at("2026-11-17T04:00:20Z")).sort()).toEqual(["kite-sync", "prices-intraday"]);
  });
  it("a slot is picked by exactly one tick", () => {
    expect(dueJobs(at("2026-11-17T03:49:59Z"))).toEqual(["prices-intraday"]); // 03:45 slot
    expect(dueJobs(at("2026-11-17T03:50:00Z"))).toEqual(["prices-intraday"]); // 03:50 slot
    expect(dueJobs(at("2026-11-17T02:35:00Z"))).toEqual([]); // 02:30 already taken by the previous tick
  });
  it("nothing runs on weekends", () => {
    expect(dueJobs(at("2026-11-21T04:00:00Z"))).toEqual([]);
  });
});
