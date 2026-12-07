"use client";

import { RefreshCwIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { syncNowAction } from "@/app/(app)/sync-actions";
import { formatAsOf } from "@/components/money";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Header "Sync now": latest holdings and trades from Kite, then prices; the page re-renders with them. */
export function SyncButton({ lastSyncedAt }: { lastSyncedAt: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const title = lastSyncedAt ? `Last synced ${formatAsOf(lastSyncedAt)}` : "Not synced yet";

  return (
    <Button
      variant="ghost"
      size="sm"
      title={title}
      aria-label={pending ? "Syncing" : `Sync now. ${title}`}
      disabled={pending}
      className="gap-1.5 px-2"
      onClick={() =>
        start(async () => {
          const r = await syncNowAction();
          if (r.status === "synced") toast.success("Synced with Kite");
          else if (r.status === "fresh") toast(`Already up to date, synced ${formatAsOf(r.at)}`);
          else if (r.status === "running") toast("A sync is already running");
          else toast.error(r.step ? `Sync failed at ${r.step}` : "Sync failed, try again in a minute");
          router.refresh();
        })
      }
    >
      <RefreshCwIcon className={cn(pending && "animate-spin")} strokeWidth={1.75} aria-hidden />
      <span className="hidden sm:inline">{pending ? "Syncing" : "Sync"}</span>
    </Button>
  );
}
