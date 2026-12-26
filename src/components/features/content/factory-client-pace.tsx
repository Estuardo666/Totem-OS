"use client";

import { useState } from "react";
import Link from "next/link";
import { ClientAvatar } from "@/components/shared/client-avatar";
import { Button } from "@/components/ui/button";
import type { ClientPace } from "@/lib/content-factory";
import { cn } from "@/lib/utils";

const VISIBLE = 6;

function paceNote({ state, expected, done, unplanned }: ClientPace): string {
  if (state === "complete") return "Plan completo";
  const behind = expected - done;
  const pace = state === "onTrack" ? "Al día" : `${behind} por detrás`;
  return unplanned > 0 ? `${pace}, ${unplanned} sin fecha` : pace;
}

/** Publicado contra contratado, con la marca de dónde debería ir hoy. */
export function FactoryClientPace({ rows }: { rows: ClientPace[] }) {
  const [showAll, setShowAll] = useState(false);
  if (rows.length === 0) return null;
  const visible = showAll ? rows : rows.slice(0, VISIBLE);
  const behind = rows.filter((row) => row.state === "behind").length;

  return (
    <section className="rounded-2xl bg-card p-5" aria-labelledby="factory-pace-title">
      <h2 id="factory-pace-title" className="text-base font-semibold">Plan del mes por cliente</h2>
      <p className="text-xs text-muted-foreground">
        {behind === 0 ? "Todos al ritmo contratado" : behind === 1 ? "1 cliente por detrás del ritmo" : `${behind} clientes por detrás del ritmo`}
      </p>
      <ul className="mt-3 space-y-1">
        {visible.map((row) => (
          <li key={row.client.id}>
            <Link
              href={`/content?view=accounts&accountsClient=${row.client.id}`}
              data-pressable=""
              className="-mx-2 flex items-center gap-3 rounded-lg p-2 outline-none hover:bg-primary/[0.08] focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ClientAvatar {...row.client} size={32} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="truncate font-medium">{row.client.name}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{row.done} de {row.total}</span>
                </span>
                <span aria-hidden className="relative mt-1.5 block h-1.5 rounded-full bg-primary/[0.1]">
                  <span
                    className={cn("absolute inset-y-0 left-0 rounded-full", row.state === "behind" ? "bg-[hsl(var(--theme-warning))]" : "bg-[hsl(var(--theme-success))]")}
                    style={{ width: `${(row.done / row.total) * 100}%` }}
                  />
                  {row.state !== "complete" && row.expected > 0 && (
                    <span className="absolute -inset-y-0.5 w-0.5 bg-foreground/60" style={{ left: `${(row.expected / row.total) * 100}%` }} />
                  )}
                </span>
                <span className={cn("mt-1 block text-xs", row.state === "behind" ? "font-medium text-amber-800 dark:text-amber-300" : "text-muted-foreground")}>
                  {paceNote(row)}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {rows.length > VISIBLE && (
        <Button variant="ghost" size="sm" className="mt-2" aria-expanded={showAll} onClick={() => setShowAll((open) => !open)}>
          {showAll ? "Ver menos" : `Ver los ${rows.length} clientes`}
        </Button>
      )}
    </section>
  );
}
