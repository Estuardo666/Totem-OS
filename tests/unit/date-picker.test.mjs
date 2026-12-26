import assert from "node:assert/strict";
import { test } from "node:test";
import * as picker from "../../src/lib/date-picker.ts";

test("el calendario coloca cada mes en su día de la semana, con lunes primero", () => {
  assert.equal(picker.firstWeekday({ year: 2026, month: 12 }), 1); // martes
  assert.equal(picker.firstWeekday({ year: 2027, month: 1 }), 4); // viernes
  assert.equal(picker.firstWeekday({ year: 2027, month: 2 }), 0); // lunes
  assert.equal(picker.firstWeekday({ year: 2026, month: 11 }), 6); // domingo
});

test("moverse con el teclado cruza meses, años y bisiestos", () => {
  assert.equal(picker.addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(picker.addDays("2027-01-03", -7), "2026-12-27");
  assert.equal(picker.addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(picker.addMonths("2027-01-31", 1), "2027-02-28");
  assert.equal(picker.addMonths("2028-02-29", -12), "2027-02-28");
  assert.equal(picker.addMonths("2026-12-15", 1), "2027-01-15");
});

test("solo acepta fechas y horas reales", () => {
  for (const value of ["", null, undefined, "2027-02-29", "2026-13-01", "2026-12-00", "2026-12"]) assert.equal(picker.parseDay(value), null);
  assert.deepEqual(picker.parseDay("2028-02-29"), { year: 2028, month: 2, day: 29 });
  for (const value of ["", "24:00", "7:30", "12:60"]) assert.equal(picker.parseTime(value), null);
  assert.deepEqual(picker.parseTime("19:30:00"), { hour: 19, minute: 30 });
  assert.equal(picker.timeKey(7, 5), "07:05");
});

test("respeta los límites del campo", () => {
  assert.equal(picker.isOutOfRange("2027-01-01", undefined, "2026-12-31"), true);
  assert.equal(picker.isOutOfRange("2026-12-31", "2026-12-31", "2026-12-31"), false);
  assert.equal(picker.clampToRange("2027-01", undefined, "2026-12"), "2026-12");
  assert.equal(picker.clampToRange("2026-01", "2026-03"), "2026-03");
});

test("hoy es el de Ecuador aunque el equipo ya esté en el día siguiente", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-01T03:00:00Z") });
  assert.equal(picker.todayKey(), "2026-12-31");
  assert.equal(picker.thisMonthKey(), "2026-12");
});
