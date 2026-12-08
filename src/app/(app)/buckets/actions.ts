"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { authorize, requireActor } from "@/lib/auth/access";
import {
  addMember,
  archiveBucket,
  BucketError,
  createBucket,
  followInstrument,
  type MemberRef,
  removeMember,
  unfollowInstrument,
  updateBucket,
} from "@/lib/buckets/actions";
import { findOrCreateInstrument } from "@/lib/market/instruments";
import { baseSymbol, type SearchHit, searchSymbols } from "@/lib/market/search";
import { YahooError } from "@/lib/market/yahoo";

// Thin wrappers: the actor checks live in src/lib/buckets/actions.ts. Expected failures
// come back as { error }; "Forbidden" still throws, since the UI never renders a control
// the actor can't use.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function refresh(bucketId?: string) {
  revalidatePath("/buckets");
  if (bucketId) revalidatePath(`/buckets/${bucketId}`);
  revalidatePath("/holdings");
  revalidatePath("/watchlist");
}

async function expected<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof BucketError) return { error: e.message };
    throw e;
  }
}

export type BucketFormResult = { ok: true; id: string } | { error: string } | null;

const fields = (fd: FormData) => ({
  name: String(fd.get("name") ?? "").slice(0, 200),
  description: String(fd.get("description") ?? "").slice(0, 1000),
  color: String(fd.get("color") ?? "chart-1"),
});

export async function createBucketAction(_prev: BucketFormResult, fd: FormData): Promise<BucketFormResult> {
  const actor = await requireActor();
  return expected(async () => {
    const b = await createBucket(actor, fields(fd));
    refresh();
    return { ok: true as const, id: b.id };
  });
}

export async function updateBucketAction(_prev: BucketFormResult, fd: FormData): Promise<BucketFormResult> {
  const actor = await requireActor();
  const id = String(fd.get("id") ?? "");
  if (!UUID.test(id)) return { error: "Bad bucket id." };
  return expected(async () => {
    await updateBucket(actor, id, fields(fd));
    refresh(id);
    return { ok: true as const, id };
  });
}

export async function archiveBucketAction(id: string) {
  const actor = await requireActor();
  if (!UUID.test(id)) throw new Error("Bad id");
  await archiveBucket(actor, id);
  refresh(id);
  // The bucket's page is gone now; the redirect's response carries the fresh list.
  redirect("/buckets");
}

export async function addMemberAction(bucketId: string, ref: MemberRef): Promise<{ created: boolean } | { error: string }> {
  const actor = await requireActor();
  const refId = "buyEventId" in ref ? ref.buyEventId : ref.watchItemId;
  if (!UUID.test(bucketId) || !UUID.test(String(refId))) return { error: "Bad id." };
  const clean: MemberRef = "buyEventId" in ref ? { buyEventId: refId } : { watchItemId: refId };
  return expected(async () => {
    const r = await addMember(actor, bucketId, clean);
    refresh(bucketId);
    return r;
  });
}

export async function removeMemberAction(bucketId: string, memberId: string) {
  const actor = await requireActor();
  if (!UUID.test(bucketId) || !UUID.test(memberId)) throw new Error("Bad id");
  await removeMember(actor, memberId);
  refresh(bucketId);
}

const MAX_FOLLOW = 20;
export type FollowResult = { added: string[]; existing: string[]; failed: string[] } | { error: string };

/**
 * Follow stocks by Yahoo symbol. Each is re-resolved here (as the watchlist add does), so a
 * client can't invent a name or market; an unknown stock gets its instrument row first.
 */
export async function followStocksAction(bucketId: string, symbols: string[]): Promise<FollowResult> {
  const actor = await authorize("suggest");
  if (!UUID.test(bucketId)) return { error: "Bad id." };
  const syms = [...new Set(symbols.map((s) => String(s).trim().slice(0, 32)).filter(Boolean))];
  if (!syms.length) return { error: "Pick at least one stock." };
  if (syms.length > MAX_FOLLOW) return { error: `At most ${MAX_FOLLOW} stocks at a time.` };
  return expected(async () => {
    const out = { added: [] as string[], existing: [] as string[], failed: [] as string[] };
    try {
      // Sequential on purpose: Yahoo rate-limits bursts.
      for (const sym of syms) {
        let hit: SearchHit | undefined;
        try {
          hit = (await searchSymbols(sym)).find((h) => h.symbol === sym);
        } catch (e) {
          if (!(e instanceof YahooError)) throw e; // no answer: report it as not followed
        }
        if (!hit) {
          out.failed.push(sym);
          continue;
        }
        const r = await followInstrument(actor, bucketId, (await findOrCreateInstrument(hit)).id);
        (r.created ? out.added : out.existing).push(baseSymbol(hit));
      }
    } finally {
      refresh(bucketId);
    }
    return out;
  });
}

/** Follow a stock the app already knows (Holdings "Add to bucket"). */
export async function followInstrumentAction(bucketId: string, instrumentId: string): Promise<{ created: boolean } | { error: string }> {
  const actor = await authorize("suggest");
  if (!UUID.test(bucketId) || !UUID.test(instrumentId)) return { error: "Bad id." };
  return expected(async () => {
    const r = await followInstrument(actor, bucketId, instrumentId);
    refresh(bucketId);
    return r;
  });
}

export async function unfollowAction(bucketId: string, instrumentId: string) {
  const actor = await requireActor();
  if (!UUID.test(bucketId) || !UUID.test(instrumentId)) throw new Error("Bad id");
  await unfollowInstrument(actor, bucketId, instrumentId);
  refresh(bucketId);
}
