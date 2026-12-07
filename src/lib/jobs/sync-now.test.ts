import { describe, expect, it, vi } from "vitest";

// Stub the DB-backed modules sync-now imports.
const getConnection = vi.fn();
const kiteCredentialsReadable = vi.fn();
const claim = vi.fn(async () => true);
const isRunning = vi.fn(async () => false);
const lastCompletedAt = vi.fn(async (): Promise<Date | null> => null);
const runJob = vi.fn();
vi.mock("@/lib/brokers/connections", () => ({ getConnection, kiteCredentialsReadable }));
vi.mock("@/lib/market/live", () => ({ claim, kiteSessionUsable: () => false }));
vi.mock("./handler", () => ({ isRunning, lastCompletedAt, runJob }));
vi.mock("./registry", () => ({ registry: { "kite-login": "LOGIN", "kite-sync": "SYNC", "prices-intraday": "PRICES" } }));

const { planSyncNow, syncNow, SYNC_NOW_MIN_GAP_MS } = await import("./sync-now");

const now = new Date("2026-12-07T06:00:00Z");
const base = { running: false, lastSyncAt: new Date(now.getTime() - 10 * 60_000), sessionUsable: true, credentialsSet: true };

describe("planSyncNow", () => {
  it("a running login or sync is never started twice", () => {
    expect(planSyncNow({ ...base, running: true }, now)).toBe("running");
  });
  it("a sync finished within the last minute just refreshes the page", () => {
    expect(planSyncNow({ ...base, lastSyncAt: new Date(now.getTime() - SYNC_NOW_MIN_GAP_MS + 1) }, now)).toBe("fresh");
    expect(planSyncNow({ ...base, lastSyncAt: new Date(now.getTime() - SYNC_NOW_MIN_GAP_MS) }, now)).toBe("kite-sync");
  });
  it("an expired Kite session logs in first (the login chains the sync)", () => {
    expect(planSyncNow({ ...base, sessionUsable: false }, now)).toBe("kite-login");
  });
  it("without stored credentials a login can't work, so it tries the sync on the current token", () => {
    expect(planSyncNow({ ...base, sessionUsable: false, credentialsSet: false }, now)).toBe("kite-sync");
  });
  it("never synced → sync", () => {
    expect(planSyncNow({ ...base, lastSyncAt: null }, now)).toBe("kite-sync");
  });
});

describe("syncNow", () => {
  it("secrets this deployment can't decrypt → fails without running a job or claiming", async () => {
    getConnection.mockResolvedValue({ status: "connected", tokenExpiresAt: null, credentialsSet: true, lastErrorStep: null });
    kiteCredentialsReadable.mockResolvedValue(false);
    expect(await syncNow(now)).toEqual({ status: "failed", step: "secrets unreadable here" });
    expect(runJob).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
  });

  it("login, then prices; reports the sync time", async () => {
    getConnection.mockResolvedValue({ status: "stale", tokenExpiresAt: null, credentialsSet: true, lastErrorStep: null });
    kiteCredentialsReadable.mockResolvedValue(true);
    const done = new Date(now.getTime() + 5_000);
    lastCompletedAt.mockImplementation(async () => null).mockImplementationOnce(async () => null).mockImplementationOnce(async () => null);
    runJob.mockImplementation(async (job: string) => {
      if (job === "kite-login") lastCompletedAt.mockImplementation(async () => done);
      return { status: "completed" };
    });
    expect(await syncNow(now)).toEqual({ status: "synced", at: done.toISOString() });
    expect(runJob.mock.calls.map((c) => c[0])).toEqual(["kite-login", "prices-intraday"]);
  });
});
