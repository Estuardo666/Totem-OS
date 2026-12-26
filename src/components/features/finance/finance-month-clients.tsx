"use client";

import { useState } from "react";
import type { FinanceDashboardPeriodSnapshot } from "@/actions/finance-actions";
import { ClientAvatar } from "@/components/shared/client-avatar";
import { ClientSearchInput, NoClientMatches } from "@/components/shared/client-search-input";
import { formatCurrencyWhole as money } from "@/lib/currency-format";
import { matchesSearch } from "@/lib/client-search";
import { cn } from "@/lib/utils";

type MonthClient = Pick<
  FinanceDashboardPeriodSnapshot["clients"][number],
  "id" | "name" | "logo" | "recognizedRevenue" | "collectedCash" | "directCosts" | "outstanding"
>;

/** Movimiento del mes cliente por cliente, con buscador. */
export function FinanceMonthClients({ clients }: { clients: MonthClient[] }) {
  const [query, setQuery] = useState("");
  const visible = clients.filter((client) => matchesSearch(client.name, query));

  if (clients.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">Sin movimientos este mes.</p>;
  }

  return (
    <>
      <ClientSearchInput value={query} onChange={setQuery} className="mb-3" />
      {visible.length === 0 ? (
        <NoClientMatches query={query} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm tabular-nums">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="pb-2 font-normal">Cliente</th>
                <th className="pb-2 text-right font-normal">Ingreso</th>
                <th className="pb-2 text-right font-normal">Cobrado</th>
                <th className="pb-2 text-right font-normal">Gastos</th>
                <th className="pb-2 text-right font-normal">Debe</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((c) => (
                <tr key={c.id} className="border-b last:border-0">
                  <td className="py-2 font-medium">
                    <span className="flex items-center gap-2.5">
                      <ClientAvatar name={c.name} logo={c.logo} />
                      {c.name}
                    </span>
                  </td>
                  <td className="py-2 text-right">{money(c.recognizedRevenue)}</td>
                  <td className="py-2 text-right">{money(c.collectedCash)}</td>
                  <td className="py-2 text-right text-muted-foreground">{money(c.directCosts)}</td>
                  <td className={cn("py-2 text-right", c.outstanding > 0 ? "font-medium text-amber-600" : "text-muted-foreground")}>
                    {c.outstanding > 0 ? money(c.outstanding) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
