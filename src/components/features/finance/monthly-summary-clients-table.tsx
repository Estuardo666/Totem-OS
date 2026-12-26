"use client";

import { useState } from "react";
import { ClientAvatar } from "@/components/shared/client-avatar";
import { ClientSearchInput, NoClientMatches } from "@/components/shared/client-search-input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { MonthlyFinancialSummaryData } from "@/actions/finance-actions";
import { formatPercent, getStatusClasses } from "@/components/features/finance/monthly-summary-utils";
import { formatCurrencyWhole } from "@/lib/currency-format";
import { matchesSearch } from "@/lib/client-search";

interface MonthlySummaryClientsTableProps {
  summary: MonthlyFinancialSummaryData;
}

export function MonthlySummaryClientsTable({ summary }: MonthlySummaryClientsTableProps) {
  const [query, setQuery] = useState("");
  const clients = summary.clients.filter((client) => matchesSearch(client.name, query));

  return (
    <Card className="border-border/60 shadow-sm">
      <CardHeader>
        <CardTitle className="text-xl">Contribución por cliente</CardTitle>
        <p className="text-sm text-muted-foreground">
          Esta tabla mezcla solo variables comparables: ingreso del mes, cobro del mes, costo directo registrado y saldo pendiente.
        </p>
        <p className="text-xs text-muted-foreground">
          Los honorarios globales no se prorratean por cliente si no están vinculados a una cuenta específica. Aquí se muestra contribución directa visible.
        </p>
      </CardHeader>
      <CardContent>
        <ClientSearchInput value={query} onChange={setQuery} className="mb-3" />
        {clients.length === 0 && query ? <NoClientMatches query={query} /> : null}
        <div className={clients.length === 0 && query ? "hidden" : "overflow-x-auto"}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Cliente</TableHead>
                <TableHead>Modelo</TableHead>
                <TableHead>Ingreso del mes</TableHead>
                <TableHead>Cobrado</TableHead>
                <TableHead>Costo directo</TableHead>
                <TableHead>Margen visible</TableHead>
                <TableHead>Saldo pendiente</TableHead>
                <TableHead>Estado</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {clients.map((client) => (
                <TableRow key={client.id}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <ClientAvatar name={client.name} logo={client.logo} size={36} />
                      <div>
                        <p className="font-medium">{client.name}</p>
                        <p className="text-xs text-muted-foreground">{client.outstanding > 0 ? "Requiere seguimiento de cobro" : "Sin presión de cartera"}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{client.billingModel}</Badge>
                  </TableCell>
                  <TableCell className="font-semibold">{formatCurrencyWhole(client.recognizedRevenue)}</TableCell>
                  <TableCell>{formatCurrencyWhole(client.collectedCash)}</TableCell>
                  <TableCell>{formatCurrencyWhole(client.directCosts)}</TableCell>
                  <TableCell>
                    <div>
                      <p className="font-semibold">{formatCurrencyWhole(client.contributionMargin)}</p>
                      <p className="text-xs text-muted-foreground">
                        {client.contributionMarginPct === null ? "Sin base" : formatPercent(client.contributionMarginPct)}
                      </p>
                    </div>
                  </TableCell>
                  <TableCell>{formatCurrencyWhole(client.outstanding)}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className={getStatusClasses(client.collectionStatus)}>
                      {client.collectionStatus}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}
