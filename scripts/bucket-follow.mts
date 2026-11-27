// pnpm bucket:follow "<bucket name>" SYMBOL [SYMBOL...] — create the bucket if missing and follow
// each stock (every past and future trade of it counts). Idempotent; acts as OWNER_EMAIL.
// Symbols are Kite trading symbols; a symbol with no instrument yet is looked up on Yahoo first.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, pool } from "@/db";
import { buckets } from "@/db/schema/buckets";
import { instruments } from "@/db/schema/market";
import type { Actor } from "@/lib/auth/access";
import { createBucket, followInstrument } from "@/lib/buckets/actions";
import { findOrCreateInstrument } from "@/lib/market/instruments";
import { baseSymbol, searchSymbols } from "@/lib/market/search";

const [name, ...symbols] = process.argv.slice(2);
const owner = process.env.OWNER_EMAIL?.trim().toLowerCase();
if (!name || !symbols.length || !owner) {
  console.error('usage: pnpm bucket:follow "<bucket name>" SYMBOL [SYMBOL...]  (OWNER_EMAIL must be set)');
  process.exit(1);
}
const actor: Actor = { kind: "owner", email: owner, hideAmounts: false, via: "session" };

const [existing] = await db
  .select()
  .from(buckets)
  .where(and(eq(buckets.name, name), isNull(buckets.archivedAt)));
const bucket = existing ?? (await createBucket(actor, { name }));
console.log(`${existing ? "using" : "created"} bucket "${bucket.name}" (${bucket.id})`);

const wanted = symbols.map((s) => s.trim().toUpperCase());
const known = await db.select().from(instruments).where(inArray(instruments.brokerSymbol, wanted));
for (const sym of wanted) {
  // One instrument per (market, symbol), whatever the exchange; a symbol can exist in both IN and US.
  let listings = known.filter((i) => i.brokerSymbol === sym);
  if (!listings.length) {
    const hit = (await searchSymbols(sym)).find((h) => baseSymbol(h) === sym);
    if (!hit) {
      console.log(`  ${sym}: not found, skipped`);
      continue;
    }
    listings = [await findOrCreateInstrument(hit)];
  }
  for (const inst of listings) {
    const r = await followInstrument(actor, bucket.id, inst.id);
    console.log(`  ${sym} (${inst.exchange}): ${r.created ? "followed" : "already followed"}`);
  }
}
await pool.end();
