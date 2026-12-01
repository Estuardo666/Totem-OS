import assert from "node:assert/strict";
import test from "node:test";
import { businessDayRange, businessMonthRange, businessYearMonth } from "../../src/lib/business-time.ts";

// 30-nov 20:00 en Ecuador ya es 1-dic 01:00 UTC (hora del servidor en Vercel).
const lastDayEvening = new Date("2026-12-01T01:00:00Z");

test("el último día del mes por la noche sigue siendo el mes en curso en Ecuador", () => {
  assert.deepEqual(businessYearMonth(lastDayEvening), { year: 2026, month: 11 });
  const { start, end } = businessMonthRange(lastDayEvening);
  assert.equal(start.toISOString(), "2026-11-01T05:00:00.000Z");
  assert.equal(end.toISOString(), "2026-12-01T05:00:00.000Z");
  assert.ok(lastDayEvening >= start && lastDayEvening < end);
});

test("un cobro del 30-nov a las 20:00 cuenta en noviembre, no en diciembre", () => {
  const paidAt = new Date("2026-12-01T01:00:00Z");
  const november = businessMonthRange(lastDayEvening);
  assert.ok(paidAt >= november.start && paidAt < november.end);
});

test("mes anterior cruza el año", () => {
  const { start, end } = businessMonthRange(new Date("2026-01-15T12:00:00Z"), -1);
  assert.equal(start.toISOString(), "2025-12-01T05:00:00.000Z");
  assert.equal(end.toISOString(), "2026-01-01T05:00:00.000Z");
});

test("el día de negocio corta a medianoche de Ecuador", () => {
  const { start, end } = businessDayRange(lastDayEvening);
  assert.equal(start.toISOString(), "2026-11-30T05:00:00.000Z");
  assert.equal(end.toISOString(), "2026-12-01T05:00:00.000Z");
});

test("al pasar la medianoche de Ecuador ya es diciembre", () => {
  assert.deepEqual(businessYearMonth(new Date("2026-12-01T05:00:00Z")), { year: 2026, month: 12 });
});
