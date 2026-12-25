import { calendarDay, ecuadorCalendarDate } from "./finance-periods.ts";

/**
 * Fechas del creador masivo de tareas ("05/01", "5 de enero", "ene 5 2027").
 *
 * Una fecha sin año se interpreta como planificación: es la más próxima dentro
 * de los siguientes meses, con un margen para registrar algo atrasado. Así, en
 * diciembre "05/01" es enero del año siguiente. Un año escrito por la persona
 * siempre se respeta, también si es histórico.
 */
const PAST_GRACE_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Las publicaciones se programan a las 20:00 de Ecuador (UTC-5, sin horario de verano). */
const PUBLISH_HOUR_UTC = 20 + 5;

const DIACRITIC_REGEX = /[\u0300-\u036f]/g;

const MONTH_LABELS: Record<string, number> = {
  ene: 1,
  enero: 1,
  feb: 2,
  febrero: 2,
  mar: 3,
  marzo: 3,
  abr: 4,
  abril: 4,
  may: 5,
  mayo: 5,
  jun: 6,
  junio: 6,
  jul: 7,
  julio: 7,
  ago: 8,
  agosto: 8,
  sep: 9,
  sept: 9,
  set: 9,
  setiembre: 9,
  septiembre: 9,
  oct: 10,
  octubre: 10,
  nov: 11,
  noviembre: 11,
  dic: 12,
  diciembre: 12,
};

export type BulkTaskDate = {
  scheduled: Date | undefined;
  due: Date | undefined;
  /** true cuando el año lo dedujo el sistema y no la persona. */
  yearInferred?: boolean;
  error?: string;
};

function inferYear(day: number, month: number, now: Date): number {
  const today = ecuadorCalendarDate(now);
  const oldest = today.getTime() - PAST_GRACE_DAYS * DAY_MS;
  const { year } = calendarDay(today);
  const candidates = [year - 1, year, year + 1];
  return candidates.find((candidate) => Date.UTC(candidate, month - 1, day) >= oldest) ?? year + 1;
}

export function parseBulkTaskDate(input: string | undefined, now: Date = new Date()): BulkTaskDate {
  if (!input) {
    return { scheduled: undefined, due: undefined, error: "Fecha faltante" };
  }

  const normalized = input
    .normalize("NFD")
    .replace(DIACRITIC_REGEX, "")
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) {
    return { scheduled: undefined, due: undefined, error: "Formato de fecha inválido" };
  }

  const buildResult = (day: number, month: number, yearStr?: string): BulkTaskDate => {
    if (day < 1 || day > 31 || month < 1 || month > 12) {
      return { scheduled: undefined, due: undefined, error: "Fecha fuera de rango" };
    }
    const year = yearStr
      ? Number(yearStr.length === 2 ? `20${yearStr}` : yearStr)
      : inferYear(day, month, now);
    if (!year) {
      return { scheduled: undefined, due: undefined, error: "Año inválido" };
    }

    const calendar = new Date(Date.UTC(year, month - 1, day));
    if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
      return { scheduled: undefined, due: undefined, error: "Fecha inválida" };
    }

    const scheduled = new Date(Date.UTC(year, month - 1, day, PUBLISH_HOUR_UTC));
    const due = new Date(scheduled.getTime() - DAY_MS);
    return { scheduled, due, yearInferred: !yearStr };
  };

  const numericMatch = normalized.match(/^(\d{1,2})[\/\-\s](\d{1,2})(?:[\/\-\s](\d{2,4}))?$/);
  if (numericMatch) {
    const [, dayStr, monthStr, yearStr] = numericMatch;
    return buildResult(Number(dayStr), Number(monthStr), yearStr);
  }

  const dayMonthWordMatch = normalized.match(/^(\d{1,2})\s*(?:de\s+)?([a-z]+)(?:\s*(?:de)?\s*(\d{2,4}))?$/);
  if (dayMonthWordMatch) {
    const [, dayStr, monthLabel, yearStr] = dayMonthWordMatch;
    const month = MONTH_LABELS[monthLabel];
    if (!month) {
      return { scheduled: undefined, due: undefined, error: "Mes inválido" };
    }
    return buildResult(Number(dayStr), month, yearStr);
  }

  const monthDayWordMatch = normalized.match(/^([a-z]+)\s*(\d{1,2})(?:\s*(?:de)?\s*(\d{2,4}))?$/);
  if (monthDayWordMatch) {
    const [, monthLabel, dayStr, yearStr] = monthDayWordMatch;
    const month = MONTH_LABELS[monthLabel];
    if (!month) {
      return { scheduled: undefined, due: undefined, error: "Mes inválido" };
    }
    return buildResult(Number(dayStr), month, yearStr);
  }

  return { scheduled: undefined, due: undefined, error: "Formato de fecha inválido" };
}

/** "mar, 5 de enero de 2027": el año siempre a la vista antes de crear. */
export function formatBulkTaskDate(date: Date): string {
  return new Intl.DateTimeFormat("es-EC", {
    timeZone: "America/Guayaquil",
    weekday: "short",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}
