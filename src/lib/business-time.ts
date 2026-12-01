/**
 * Calendario de negocio de Totem: los meses y días se cortan en hora de
 * Ecuador, no en la hora local del servidor (Vercel corre en UTC). Sin esto,
 * desde las 19:00 del último día del mes el servidor ya "está" en el mes
 * siguiente y los ingresos del mes aparecen en 0.
 */
export const BUSINESS_TIME_ZONE = "America/Guayaquil";

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function zonedParts(date: Date, timeZone: string): ZonedParts {
  const values = new Map(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(date)
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: values.get("year")!,
    month: values.get("month")!,
    day: values.get("day")!,
    hour: values.get("hour")!,
    minute: values.get("minute")!,
    second: values.get("second")!,
  };
}

/** Instante UTC que corresponde a una hora de pared en la zona dada. */
function zonedWallTimeToInstant(year: number, monthIndex: number, day: number, timeZone: string): Date {
  const guess = Date.UTC(year, monthIndex, day);
  const parts = zonedParts(new Date(guess), timeZone);
  const offset = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - guess;
  return new Date(guess - offset);
}

/** Año y mes (1-12) del calendario de negocio para un instante. */
export function businessYearMonth(now: Date = new Date(), timeZone = BUSINESS_TIME_ZONE): { year: number; month: number } {
  const { year, month } = zonedParts(now, timeZone);
  return { year, month };
}

/**
 * Rango [start, end) del mes de negocio que contiene `now`, desplazado
 * `monthOffset` meses (-1 = mes anterior).
 */
export function businessMonthRange(
  now: Date = new Date(),
  monthOffset = 0,
  timeZone = BUSINESS_TIME_ZONE,
): { start: Date; end: Date } {
  const { year, month } = zonedParts(now, timeZone);
  const startMonthIndex = month - 1 + monthOffset;
  return {
    start: zonedWallTimeToInstant(year, startMonthIndex, 1, timeZone),
    end: zonedWallTimeToInstant(year, startMonthIndex + 1, 1, timeZone),
  };
}

/** Rango [start, end) del día de negocio que contiene `now`. */
export function businessDayRange(now: Date = new Date(), timeZone = BUSINESS_TIME_ZONE): { start: Date; end: Date } {
  const { year, month, day } = zonedParts(now, timeZone);
  return {
    start: zonedWallTimeToInstant(year, month - 1, day, timeZone),
    end: zonedWallTimeToInstant(year, month - 1, day + 1, timeZone),
  };
}
