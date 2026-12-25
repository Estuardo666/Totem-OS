/**
 * Períodos financieros (año + mes) en el calendario de Ecuador.
 *
 * Nada de este módulo depende de la zona horaria del proceso: los rangos se
 * calculan con UTC y el desfase fijo de Ecuador (UTC-5, sin horario de verano).
 *
 * El significado de una fecha depende del CAMPO, no de su hora:
 *
 * - Momento real (`Transaction.createdAt`, `Transaction.paidAt`,
 *   `Invoice.paidAt`): instante exacto. `2027-01-01T00:00:00Z` son las 19:00
 *   del 31 de diciembre en Ecuador, así que pertenece a diciembre.
 *   Usar `instantPeriod` / `instantWhere`.
 *
 * - Fecha de calendario (`Expense.date`, `Invoice.generatedAt`,
 *   `Invoice.dueDate`): un día elegido en un formulario, guardado a medianoche
 *   UTC. `2027-01-01T00:00:00Z` es el 1 de enero en cualquier zona horaria.
 *   Estas columnas también guardan momentos reales de registros antiguos, que
 *   se leen en hora de Ecuador. Usar `calendarPeriod` / `calendarDateWhere`.
 *
 * Los rangos son siempre [start, end): el inicio de un mes es el fin del
 * anterior, así que ningún registro cae en dos períodos ni queda fuera.
 */

const ECUADOR_OFFSET_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** `month` va de 1 a 12. */
export type Period = { year: number; month: number };
export type PeriodRange = { start: Date; end: Date };
type CalendarDay = Period & { day: number };

const MONTH_NAMES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

// ---------------------------------------------------------------------------
// Aritmética de períodos
// ---------------------------------------------------------------------------

export function periodKey({ year, month }: Period): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** "2027-01" → { year: 2027, month: 1 }. Devuelve null si no es un mes válido. */
export function parsePeriod(value: string | null | undefined): Period | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value?.trim() ?? "");
  return match ? { year: Number(match[1]), month: Number(match[2]) } : null;
}

export function shiftPeriod({ year, month }: Period, months: number): Period {
  const index = year * 12 + (month - 1) + months;
  return { year: Math.floor(index / 12), month: (((index % 12) + 12) % 12) + 1 };
}

/** Negativo si `a` es anterior a `b`, 0 si son el mismo mes, positivo si es posterior. */
export function comparePeriods(a: Period, b: Period): number {
  return a.year * 12 + a.month - (b.year * 12 + b.month);
}

export function daysInPeriod({ year, month }: Period): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** "diciembre de 2026" */
export function periodLabel({ year, month }: Period): string {
  return `${MONTH_NAMES[month - 1]} de ${year}`;
}

/** [medianoche de Ecuador del día 1, medianoche de Ecuador del día 1 siguiente). */
export function periodRange({ year, month }: Period): PeriodRange {
  return {
    start: new Date(Date.UTC(year, month - 1, 1) + ECUADOR_OFFSET_MS),
    end: new Date(Date.UTC(year, month, 1) + ECUADOR_OFFSET_MS),
  };
}

/**
 * Mediodía de Ecuador de un día del período. El día se ajusta al último del mes
 * (31 en febrero → 28 o 29). A esa hora ninguna zona horaria de uso real
 * muestra otro día, y no se confunde con una fecha de calendario.
 */
export function noonOfPeriodDay(period: Period, day: number): Date {
  const safeDay = Math.min(Math.max(1, day), daysInPeriod(period));
  return new Date(Date.UTC(period.year, period.month - 1, safeDay, 12) + ECUADOR_OFFSET_MS);
}

// ---------------------------------------------------------------------------
// Momentos reales
// ---------------------------------------------------------------------------

function ecuadorDay(date: Date): CalendarDay {
  const local = new Date(date.getTime() - ECUADOR_OFFSET_MS);
  return { year: local.getUTCFullYear(), month: local.getUTCMonth() + 1, day: local.getUTCDate() };
}

export function instantPeriod(date: Date): Period {
  const { year, month } = ecuadorDay(date);
  return { year, month };
}

export function currentPeriod(now: Date = new Date()): Period {
  return instantPeriod(now);
}

export function instantWhere({ start, end }: PeriodRange) {
  return { gte: start, lt: end };
}

// ---------------------------------------------------------------------------
// Fechas de calendario
// ---------------------------------------------------------------------------

function isUtcMidnight(date: Date): boolean {
  return date.getTime() % DAY_MS === 0;
}

export function calendarDay(date: Date): CalendarDay {
  if (!isUtcMidnight(date)) return ecuadorDay(date);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

export function calendarPeriod(date: Date): Period {
  const { year, month } = calendarDay(date);
  return { year, month };
}

/** Normaliza a medianoche UTC del mismo día, la forma en que se guarda una fecha de calendario. */
export function toCalendarDate(date: Date): Date {
  const { year, month, day } = calendarDay(date);
  return new Date(Date.UTC(year, month - 1, day));
}

/** Día de Ecuador en que ocurre un momento real (por defecto, hoy), como fecha de calendario. */
export function ecuadorCalendarDate(instant: Date = new Date()): Date {
  const { year, month, day } = ecuadorDay(instant);
  return new Date(Date.UTC(year, month - 1, day));
}

/** "01/01/2027": el mismo día para todos, sin importar la zona del navegador. */
export function formatCalendarDay(date: Date): string {
  const { year, month, day } = calendarDay(date);
  return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`;
}

/** Días de calendario entre dos fechas (positivo si `to` es posterior). */
export function calendarDaysBetween(from: Date, to: Date): number {
  return Math.round((toCalendarDate(to).getTime() - toCalendarDate(from).getTime()) / DAY_MS);
}

/**
 * Filtro de Prisma para una columna de fecha de calendario. `range` debe cortar
 * a medianoche de Ecuador (lo que devuelve `periodRange`).
 *
 * El primer día guardado a medianoche UTC queda 5 horas antes de `start`: se
 * incluye por igualdad. El primer día del rango siguiente cae 5 horas antes de
 * `end`: se excluye por igualdad. Cualquier otro valor se compara como momento.
 */
export function calendarDateWhere<Field extends string>(field: Field, { start, end }: PeriodRange) {
  const firstDay = new Date(start.getTime() - ECUADOR_OFFSET_MS);
  const nextFirstDay = new Date(end.getTime() - ECUADOR_OFFSET_MS);
  return {
    OR: [
      { [field]: firstDay },
      { [field]: { gte: start, lt: end, not: nextFirstDay } },
    ] as Array<Record<Field, Date | { gte: Date; lt: Date; not: Date }>>,
  };
}

/** Igual que `calendarDateWhere`, sin límite inferior: todo lo anterior a `end`. */
export function calendarDateBeforeWhere<Field extends string>(field: Field, end: Date) {
  const nextFirstDay = new Date(end.getTime() - ECUADOR_OFFSET_MS);
  return { [field]: { lt: end, not: nextFirstDay } } as Record<Field, { lt: Date; not: Date }>;
}
