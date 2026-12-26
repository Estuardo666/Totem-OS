"use client";

import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { formatCurrency } from "@/lib/currency-format";
import type { PauseBillingPlan } from "@/lib/client-pause-service";

interface ClientPauseBillingDialogProps {
  /** El diálogo está abierto mientras haya un plan con meses por decidir. */
  plan: PauseBillingPlan | null;
  clientName: string;
  nextStatus: string | undefined;
  isPending: boolean;
  onCancel: () => void;
  onConfirm: (waivedPeriods: string[]) => void;
}

/** Al pausar o reactivar un cliente, decide qué pasa con cada mes sin pago. */
export function ClientPauseBillingDialog({ plan, clientName, nextStatus, isPending, onCancel, onConfirm }: ClientPauseBillingDialogProps) {
  // El último plan se conserva para que el texto no desaparezca durante el cierre.
  const [shown, setShown] = useState<(PauseBillingPlan & { inactive: boolean }) | null>(null);
  const [waived, setWaived] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!plan) return;
    setShown({ ...plan, inactive: nextStatus === "INACTIVE" });
    setWaived(Object.fromEntries(plan.months.map((month) => [month.period, month.waive])));
  }, [plan, nextStatus]);

  const months = shown?.months ?? [];
  const isPause = shown?.action === "PAUSE";
  const title = !isPause
    ? `Reactivar a ${clientName}`
    : shown?.inactive ? `Marcar a ${clientName} como inactivo` : `Pausar a ${clientName}`;
  const confirmLabel = !isPause ? "Reactivar" : shown?.inactive ? "Marcar inactivo" : "Pausar";
  const debt = months.filter((month) => !waived[month.period]).reduce((sum, month) => sum + month.amount, 0);

  return (
    <AlertDialog open={plan !== null} onOpenChange={(open) => !open && !isPending && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {isPause
              ? "Mientras no trabaje, no se le cobra ningún mes nuevo. Elige qué pasa con los meses sin pago."
              : "Estos meses no tienen pago. Los que no se cobran quedan exonerados y no aparecen como deuda."}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <ul className="-mx-1 max-h-[45vh] space-y-3 overflow-y-auto px-1">
          {months.map((month) => (
            <li key={month.period} className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium first-letter:uppercase">{month.label}</p>
                <p className="text-xs tabular-nums text-muted-foreground">{formatCurrency(month.amount)}</p>
              </div>
              <Segmented
                label={month.label}
                value={waived[month.period] ? "waive" : "charge"}
                onChange={(value) => setWaived((current) => ({ ...current, [month.period]: value === "waive" }))}
                options={[
                  { value: "waive", label: "No cobrar" },
                  { value: "charge", label: "Cobrar" },
                ]}
              />
            </li>
          ))}
        </ul>

        <p className="text-sm">
          {debt > 0 ? (
            <>
              Quedará debiendo <span className="font-semibold tabular-nums">{formatCurrency(debt)}</span>.
            </>
          ) : (
            "No quedará debiendo nada de estos meses."
          )}
        </p>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancelar</AlertDialogCancel>
          <Button
            type="button"
            disabled={isPending}
            onClick={() => onConfirm(months.filter((month) => waived[month.period]).map((month) => month.period))}
          >
            {isPending ? "Guardando..." : confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
