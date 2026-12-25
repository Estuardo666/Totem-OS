/** Reglas puras de la fecha de cobro o pago (`paidAt`) de transacciones y facturas. */

import {
  comparePeriods,
  currentPeriod,
  daysInPeriod,
  ecuadorCalendarDate,
  noonOfPeriodDay,
  parsePeriod,
  type Period,
} from "./finance-periods.ts";

/**
 * Fecha real de cobro o pago. Sin valor, es ahora. "YYYY-MM-DD" se guarda a
 * mediodía de Ecuador. Una fecha inexistente o futura se rechaza: guardarla
 * como hoy movería el dinero de mes sin que nadie lo note.
 */
export function resolvePaidAt(value?: string | null, now: Date = new Date()): Date {
  if (!value) return now;
  const match = /^(\d{4}-\d{2})-(\d{2})$/.exec(value);
  const period = parsePeriod(match?.[1]);
  const day = Number(match?.[2]);
  if (!period || day < 1 || day > daysInPeriod(period)) throw new Error("La fecha de pago no es válida");

  const paidAt = noonOfPeriodDay(period, day);
  if (ecuadorCalendarDate(paidAt) > ecuadorCalendarDate(now)) throw new Error("La fecha de pago no puede ser futura");
  return paidAt;
}

/** Exige un mes existente que no sea posterior al actual en Ecuador. */
export function requirePastOrCurrentPeriod(period: Period | null, now: Date = new Date()): Period {
  if (!period || period.month < 1 || period.month > 12) throw new Error("El período no es válido");
  if (comparePeriods(period, currentPeriod(now)) > 0) throw new Error("El período no puede ser futuro");
  return period;
}

/**
 * Fecha de devengo (`Transaction.createdAt`) de un movimiento que corresponde a
 * `period`: ahora si es el mes en curso; si es un mes anterior, el mediodía de
 * su último día.
 */
export function accrualDate(period: Period, now: Date = new Date()): Date {
  requirePastOrCurrentPeriod(period, now);
  return comparePeriods(period, currentPeriod(now)) === 0 ? now : noonOfPeriodDay(period, 31);
}

/**
 * Cómo cambia `paidAt` al guardar. `undefined` = no tocar la columna.
 *
 * - Pasar a pagado registra la fecha indicada o la actual.
 * - Volver a guardar algo ya pagado conserva su fecha, salvo que se indique
 *   otra. Un registro histórico pagado sin fecha sigue sin fecha.
 * - Volver a pendiente la borra: ya no hay cobro.
 * - Anular la conserva como rastro; un anulado no suma en ningún reporte.
 */
export function paidAtChange(input: {
  currentStatus: string;
  nextStatus?: string;
  requested?: Date;
  now?: Date;
}): Date | null | undefined {
  const { currentStatus, nextStatus = currentStatus, requested, now = new Date() } = input;
  if (nextStatus === "PAID") return currentStatus === "PAID" ? requested : requested ?? now;
  if (nextStatus === "CANCELLED") return undefined;
  return currentStatus === nextStatus ? undefined : null;
}
