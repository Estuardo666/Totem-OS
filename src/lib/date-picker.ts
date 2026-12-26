/** Aritmética de los selectores de fecha. Trabaja con los textos de los campos: "2026-12-25", "2026-12" y "19:30". */

import { currentPeriod, daysInPeriod, ecuadorCalendarDate, parsePeriod, periodKey, shiftPeriod, type Period } from "./finance-periods.ts";

export const MONTHS_SHORT = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
export const WEEKDAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

const pad = (value: number) => String(value).padStart(2, "0");

export function dayKey(period: Period, day: number): string {
  return `${periodKey(period)}-${pad(day)}`;
}

/** null si el texto no es un día real del calendario. */
export function parseDay(value: string | null | undefined): (Period & { day: number }) | null {
  const match = /^(\d{4}-\d{2})-(\d{2})$/.exec(value ?? "");
  const period = match && parsePeriod(match[1]);
  const day = match ? Number(match[2]) : 0;
  return period && day >= 1 && day <= daysInPeriod(period) ? { ...period, day } : null;
}

/** Hoy y este mes en Ecuador, sin importar la zona del navegador. */
export const todayKey = () => ecuadorCalendarDate().toISOString().slice(0, 10);
export const thisMonthKey = () => periodKey(currentPeriod());

/** Columna (0 = lunes) en la que cae el día 1. */
export function firstWeekday({ year, month }: Period): number {
  return (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
}

export function addDays(value: string, days: number): string {
  const { year, month, day } = parseDay(value)!;
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Mismo día de otro mes; el 31 pasa al último día si el mes es más corto. */
export function addMonths(value: string, months: number): string {
  const { day, ...from } = parseDay(value)!;
  const period = shiftPeriod(from, months);
  return dayKey(period, Math.min(day, daysInPeriod(period)));
}

/** Los tres formatos se ordenan igual como texto que como fecha. */
export function isOutOfRange(value: string, min?: string, max?: string): boolean {
  return (Boolean(min) && value < min!) || (Boolean(max) && value > max!);
}

export function clampToRange(value: string, min?: string, max?: string): string {
  if (min && value < min) return min;
  return max && value > max ? max : value;
}

export function timeKey(hour: number, minute: number): string {
  return `${pad(hour)}:${pad(minute)}`;
}

export function parseTime(value: string | null | undefined): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(value ?? "");
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}
