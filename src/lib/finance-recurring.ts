/** Reglas puras de las mensualidades recurrentes, por cliente + año + mes. */

import { calendarDay, comparePeriods, daysInPeriod, periodKey, shiftPeriod, type Period } from "./finance-periods.ts";

export type RecurringException = { type: string; overrideAmount: number | null };
export type RecurringClosure = { accrualStatus: string; accruedAmount: number };

const roundCurrency = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/**
 * Primer mes que se cobra: el de inicio, o el siguiente si el cliente empezó
 * después de su día de pago. `startDate` puede ser la fecha de calendario del
 * formulario o el momento en que se creó el cliente.
 */
export function firstBillingPeriod(startDate: Date, paymentDay: number): Period {
  const { year, month, day } = calendarDay(startDate);
  const dueDay = Math.min(paymentDay, daysInPeriod({ year, month }));
  return day > dueDay ? shiftPeriod({ year, month }, 1) : { year, month };
}

/** Todos los meses entre dos períodos, ambos incluidos. */
export function periodsBetween(start: Period, end: Period): Period[] {
  const periods: Period[] = [];
  for (let period = start; comparePeriods(period, end) <= 0; period = shiftPeriod(period, 1)) periods.push(period);
  return periods;
}

/**
 * Monto de una mensualidad. El cierre del mes manda sobre la excepción, y la
 * excepción sobre la tarifa vigente: cambiar la tarifa hoy no altera un mes
 * cerrado.
 */
export function recurringCharge(input: {
  monthlyRate: number;
  exception?: RecurringException | null;
  closure?: RecurringClosure | null;
}): number {
  const { monthlyRate, exception, closure } = input;
  if (closure) return closure.accrualStatus === "NONE" ? 0 : closure.accruedAmount;
  if (exception?.type === "SKIP" || exception?.type === "MARK_AS_PAID") return 0;
  if (exception?.type === "OVERRIDE_AMOUNT") return exception.overrideAmount ?? monthlyRate;
  return monthlyRate;
}

/** Lo que falta por cobrar de una mensualidad. */
export function recurringBalance(charge: number, paid: number): number {
  return Math.max(0, roundCurrency(charge - paid));
}

/** Motivo de los meses que la app exonera por una pausa. El más reciente marca desde cuándo rige. */
export const PAUSE_REASON = "Cliente en pausa";
/** Motivo de los meses que conservan la tarifa anterior: los fija la app, no son una decisión del usuario. */
export const RATE_FREEZE_REASON = "Fee congelado por cambio de tarifa";

/** Un cliente pausado o inactivo no genera mensualidades nuevas. */
export function isDormantStatus(status: string): boolean {
  return status === "PAUSED" || status === "INACTIVE";
}

/**
 * Meses sin decisión propia que cubre una pausa en curso, desde `pausedFrom`
 * hasta `end`. Los anteriores a la pausa siguen siendo deuda.
 */
export function pausedPeriods(input: {
  pausedFrom: Period | null | undefined;
  end: Period;
  decided: ReadonlySet<string>;
}): Period[] {
  if (!input.pausedFrom) return [];
  return periodsBetween(input.pausedFrom, input.end).filter((period) => !input.decided.has(periodKey(period)));
}
