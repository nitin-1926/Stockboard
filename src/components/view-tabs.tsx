"use client";

import { Tabs } from "radix-ui";
import type { ReactNode } from "react";

/**
 * Client tabs styled like Segmented. Panels render on the server and arrive as children, so
 * switching is instant and the picked tab survives the live refresh. First tab opens.
 */
export function ViewTabs({ label, tabs }: { label: string; tabs: { value: string; label: ReactNode; content: ReactNode }[] }) {
  if (!tabs.length) return null;
  return (
    <Tabs.Root defaultValue={tabs[0].value} className="flex flex-col gap-3">
      <Tabs.List aria-label={label} className="inline-flex w-fit max-w-full overflow-x-auto rounded-md bg-muted p-0.5">
        {tabs.map((t) => (
          <Tabs.Trigger
            key={t.value}
            value={t.value}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-[5px] px-3 text-[13px] font-medium whitespace-nowrap text-muted-foreground tabular-nums transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-xs data-[state=active]:ring-1 data-[state=active]:ring-border md:min-h-7"
          >
            {t.label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {tabs.map((t) => (
        <Tabs.Content key={t.value} value={t.value} className="outline-none">
          {t.content}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}
