/**
 * Transición de año en las reglas puras de fechas. Cada caso se repite con el
 * proceso en cuatro zonas horarias: el resultado debe depender de Ecuador.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  calendarDateWhere,
  calendarPeriod,
  currentPeriod,
  daysInPeriod,
  ecuadorCalendarDate,
  formatCalendarDay,
  instantWhere,
  noonOfPeriodDay,
  parsePeriod,
  periodKey,
  periodLabel,
  periodRange,
  shiftPeriod,
  toCalendarDate,
} from "../../src/lib/finance-periods.ts";
import { firstBillingPeriod, periodsBetween, recurringBalance, recurringCharge } from "../../src/lib/finance-recurring.ts";
import { accrualDate, paidAtChange, requirePastOrCurrentPeriod, resolvePaidAt } from "../../src/lib/finance-payment-state.ts";
import { rehydrateQueueItem } from "../../src/lib/finance-offline-store.ts";
import { formatBulkTaskDate, parseBulkTaskDate } from "../../src/lib/content-bulk-date.ts";
import { sriDisplayDate } from "../../src/lib/sri/ecuador-date.ts";

const ZONES = ["UTC", "America/Guayaquil", "America/New_York", "Europe/Madrid"];
const ec = (wallTime) => new Date(`${wallTime.replace(" ", "T")}-05:00`);
const utcDay = (day) => new Date(`${day}T00:00:00.000Z`);
const inRange = (date, { gte, lt }) => date >= gte && date < lt;

/** Evalúa en memoria el filtro de Prisma que produce `calendarDateWhere`. */
function matches(where, row) {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return condition.some((option) => matches(option, row));
    if (key === "AND") return [condition].flat().every((option) => matches(option, row));
    if (key === "NOT") return ![condition].flat().some((option) => matches(option, row));
    const value = row[key].getTime();
    if (condition instanceof Date) return value === condition.getTime();
    return Object.entries(condition).every(([operator, limit]) => ({
      equals: () => value === limit.getTime(),
      not: () => value !== limit.getTime(),
      gt: () => value > limit.getTime(),
      gte: () => value >= limit.getTime(),
      lt: () => value < limit.getTime(),
      lte: () => value <= limit.getTime(),
    })[operator]());
  });
}

function everyZone(name, run) {
  for (const zone of ZONES) {
    test(`${name} [${zone}]`, () => {
      const previous = process.env.TZ;
      process.env.TZ = zone;
      try {
        assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, zone);
        run();
      } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
      }
    });
  }
}

const CRITICAL_INSTANTS = [
  ["2026-12-01 00:00:00", "2026-12", "2026-12-01"],
  ["2026-12-28 12:00:00", "2026-12", "2026-12-28"],
  ["2026-12-30 23:59:59", "2026-12", "2026-12-30"],
  ["2026-12-31 00:00:00", "2026-12", "2026-12-31"],
  ["2026-12-31 18:59:59", "2026-12", "2026-12-31"],
  ["2026-12-31 19:00:00", "2026-12", "2026-12-31"],
  ["2026-12-31 23:59:59.999", "2026-12", "2026-12-31"],
  ["2027-01-01 00:00:00", "2027-01", "2027-01-01"],
  ["2027-01-01 00:00:00.001", "2027-01", "2027-01-01"],
  ["2027-01-01 08:00:00", "2027-01", "2027-01-01"],
  ["2027-01-31 23:59:59", "2027-01", "2027-01-31"],
  ["2027-02-01 00:00:00", "2027-02", "2027-02-01"],
  ["2027-02-28 23:59:59", "2027-02", "2027-02-28"],
  ["2027-03-01 00:00:00", "2027-03", "2027-03-01"],
  ["2027-12-31 23:59:59", "2027-12", "2027-12-31"],
  ["2028-01-01 00:00:00", "2028-01", "2028-01-01"],
  ["2028-02-29 12:00:00", "2028-02", "2028-02-29"],
];

everyZone("los 17 instantes críticos caen en un único período", () => {
  const periods = periodsBetween({ year: 2026, month: 11 }, { year: 2028, month: 3 });
  for (const [wallTime, month, day] of CRITICAL_INSTANTS) {
    const now = ec(wallTime);
    assert.equal(periodKey(currentPeriod(now)), month, wallTime);
    assert.equal(ecuadorCalendarDate(now).toISOString().slice(0, 10), day, wallTime);
    assert.deepEqual(periods.filter((period) => inRange(now, instantWhere(periodRange(period)))).map(periodKey), [month], wallTime);
    assert.equal(sriDisplayDate(now), day.split("-").reverse().join("/"), wallTime);
    // El mes anterior siempre cruza bien el año.
    assert.equal(periodKey(shiftPeriod(currentPeriod(now), -1)), periodKey(currentPeriod(new Date(periodRange(parsePeriod(month)).start.getTime() - 1))));
  }
  assert.equal(periodKey(shiftPeriod({ year: 2027, month: 1 }, -1)), "2026-12");
  assert.equal(periodKey(shiftPeriod({ year: 2026, month: 12 }, 1)), "2027-01");
  assert.equal(periodLabel({ year: 2027, month: 1 }), "enero de 2027");
});

everyZone("una fecha de calendario pertenece a su mes, en memoria y en el filtro de base", () => {
  const periods = periodsBetween({ year: 2026, month: 10 }, { year: 2028, month: 4 });
  for (let time = utcDay("2026-12-01").getTime(); time <= utcDay("2028-03-02").getTime(); time += 24 * 60 * 60 * 1000) {
    const date = new Date(time);
    const month = date.toISOString().slice(0, 7);
    assert.equal(periodKey(calendarPeriod(date)), month);
    assert.deepEqual(periods.filter((period) => matches(calendarDateWhere("date", periodRange(period)), { date })).map(periodKey), [month]);
  }
  // Registro antiguo guardado como momento real: 31 de diciembre a las 23:59.
  const late = ec("2026-12-31 23:59:00");
  assert.equal(periodKey(calendarPeriod(late)), "2026-12");
  assert.deepEqual(periods.filter((period) => matches(calendarDateWhere("date", periodRange(period)), { date: late })).map(periodKey), ["2026-12"]);
  assert.equal(formatCalendarDay(utcDay("2027-01-01")), "01/01/2027");
  assert.equal(toCalendarDate(late).toISOString(), "2026-12-31T00:00:00.000Z");
});

everyZone("febrero, el año bisiesto y el día de pago 31", () => {
  assert.deepEqual([2027, 2028].map((year) => daysInPeriod({ year, month: 2 })), [28, 29]);
  assert.equal(noonOfPeriodDay({ year: 2027, month: 2 }, 31).toISOString(), "2027-02-28T17:00:00.000Z");
  assert.equal(noonOfPeriodDay({ year: 2028, month: 2 }, 31).toISOString(), "2028-02-29T17:00:00.000Z");
  assert.equal(resolvePaidAt("2028-02-29", ec("2028-03-01 09:00:00")).toISOString(), "2028-02-29T17:00:00.000Z");
  assert.throws(() => resolvePaidAt("2027-02-29", ec("2027-03-01 09:00:00")), /no es válida/);
});

everyZone("el primer cobro de un cliente según su inicio y su día de pago", () => {
  const first = (start, paymentDay) => periodKey(firstBillingPeriod(start, paymentDay));
  for (const paymentDay of [1, 15, 28, 29, 30, 31]) assert.equal(first(utcDay("2027-01-01"), paymentDay), "2027-01", `pago ${paymentDay}`);
  assert.equal(first(utcDay("2026-12-16"), 15), "2027-01");
  assert.equal(first(utcDay("2027-02-28"), 31), "2027-02");
  assert.equal(first(ec("2026-12-31 20:00:00"), 31), "2026-12");
  assert.equal(periodsBetween({ year: 2024, month: 11 }, { year: 2027, month: 1 }).length, 27);
});

test("el cierre manda sobre la excepción y la excepción sobre la tarifa vigente", () => {
  const closure = { accrualStatus: "ACCRUED", accruedAmount: 500 };
  assert.equal(recurringCharge({ monthlyRate: 900, closure }), 500);
  assert.equal(recurringCharge({ monthlyRate: 900, closure: { accrualStatus: "NONE", accruedAmount: 0 } }), 0);
  assert.equal(recurringCharge({ monthlyRate: 900, exception: { type: "OVERRIDE_AMOUNT", overrideAmount: 450 } }), 450);
  assert.equal(recurringCharge({ monthlyRate: 900, exception: { type: "SKIP", overrideAmount: null } }), 0);
  assert.equal(recurringCharge({ monthlyRate: 900 }), 900);
  assert.equal(recurringBalance(600, 200), 400);
  assert.equal(recurringBalance(0.3, 0.1), 0.2);
  assert.equal(recurringBalance(600, 700), 0);
});

everyZone("la fecha de pago se fija una vez y solo la cambia quien la indica", () => {
  const now = ec("2027-01-05 10:00:00");
  const requested = ec("2027-01-03 12:00:00");
  assert.equal(paidAtChange({ currentStatus: "PENDING", nextStatus: "PAID", now }), now);
  assert.equal(paidAtChange({ currentStatus: "PENDING", nextStatus: "PAID", requested, now }), requested);
  assert.equal(paidAtChange({ currentStatus: "PAID", nextStatus: "PAID", now }), undefined);
  assert.equal(paidAtChange({ currentStatus: "PAID", now }), undefined);
  assert.equal(paidAtChange({ currentStatus: "PAID", requested, now }), requested);
  assert.equal(paidAtChange({ currentStatus: "PAID", nextStatus: "PENDING", now }), null);
  assert.equal(paidAtChange({ currentStatus: "PAID", nextStatus: "CANCELLED", now }), undefined);
});

everyZone("un pago fuera de su mes se fecha dentro del mes que salda; el futuro se rechaza", () => {
  const now = ec("2027-01-05 10:00:00");
  assert.equal(accrualDate({ year: 2026, month: 12 }, now).toISOString(), "2026-12-31T17:00:00.000Z");
  assert.equal(accrualDate({ year: 2027, month: 1 }, now), now);
  assert.throws(() => accrualDate({ year: 2027, month: 2 }, now), /futuro/);
  assert.throws(() => resolvePaidAt("2027-01-06", now), /futura/);
  // A las 23:00 del 31 de diciembre todavía no se puede fechar en enero.
  assert.throws(() => resolvePaidAt("2027-01-01", ec("2026-12-31 23:00:00")), /futura/);
  assert.throws(() => requirePastOrCurrentPeriod(null, now), /no es válido/);
});

everyZone("lo guardado sin conexión el 31 de diciembre sigue siendo de diciembre al sincronizar en enero", () => {
  const createdAt = ec("2026-12-31 21:00:00").toISOString();
  const replay = (kind, payload) => rehydrateQueueItem({ id: kind, kind, createdAt, payload }).payload;
  assert.equal(replay("MARK_INVOICE_PAID", {}).paidAt, "2026-12-31");
  assert.equal(replay("MARK_TRANSACTION_PAID", {}).paidAt, "2026-12-31");
  assert.equal(replay("MARK_RECURRING_PAID", { paidAt: "2026-12-30" }).paidAt, "2026-12-30");
  assert.equal(replay("CREATE_TRANSACTION", { status: "PAID" }).periodMonth, "2026-12");
  assert.equal(replay("CREATE_TRANSACTION", { status: "PENDING" }).paidAt, undefined);
  assert.equal(replay("CREATE_EXPENSE", {}).date.toISOString(), "2026-12-31T00:00:00.000Z");
  assert.equal(replay("CREATE_INVOICE", { status: "PAID" }).generatedAt.toISOString(), createdAt);
});

everyZone("el creador masivo entiende enero cuando se escribe en diciembre", () => {
  const day = (input, now) => {
    const { scheduled, due, error } = parseBulkTaskDate(input, ec(now));
    if (error) return error;
    assert.equal(scheduled.getTime() - due.getTime(), 24 * 60 * 60 * 1000);
    return new Date(scheduled.getTime() - 5 * 60 * 60 * 1000).toISOString().slice(0, 16);
  };
  const december = "2026-12-28 10:00:00";
  for (const input of ["05/01", "5-1", "5 de enero", "enero 5", "5 ene"]) assert.equal(day(input, december), "2027-01-05T20:00", input);
  assert.equal(day("30/12", december), "2026-12-30T20:00");
  assert.equal(day("15/11", december), "2026-11-15T20:00");
  // En la noche del 31 en Ecuador ya es enero en UTC: el resultado no cambia.
  assert.equal(day("01/01", "2026-12-31 23:59:59"), "2027-01-01T20:00");
  assert.equal(day("28/12", "2027-01-03 10:00:00"), "2026-12-28T20:00");
  assert.equal(day("20/12", "2027-03-15 10:00:00"), "2027-12-20T20:00");
  // El año escrito siempre manda, también si es histórico.
  assert.equal(day("05/01/2026", december), "2026-01-05T20:00");
  assert.equal(day("05/01/26", december), "2026-01-05T20:00");
  assert.equal(day("5 de enero de 2027", december), "2027-01-05T20:00");
  // Bisiesto
  assert.equal(day("29/02", "2027-12-20 10:00:00"), "2028-02-29T20:00");
  assert.equal(day("29/02", december), "Fecha inválida");
  assert.equal(day("31/13", december), "Fecha fuera de rango");
  assert.equal(day("", december), "Fecha faltante");
  assert.match(formatBulkTaskDate(parseBulkTaskDate("05/01", ec(december)).scheduled), /5 de enero de 2027/);
});
