"use server";

import { revalidatePath } from "next/cache";
import { requireActor } from "@/lib/auth/access";
import { type SyncNowResult, syncNow } from "@/lib/jobs/sync-now";

/** Any viewer (owner, invitee or share link) may refresh the data; throttling lives in syncNow. */
export async function syncNowAction(): Promise<SyncNowResult> {
  await requireActor();
  try {
    return await syncNow();
  } catch (e) {
    console.error("[sync-now] failed", e);
    return { status: "failed" };
  } finally {
    revalidatePath("/", "layout");
  }
}
