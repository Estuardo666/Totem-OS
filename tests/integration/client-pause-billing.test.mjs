/**
 * Pausar y reactivar clientes con mensualidad, contra PostgreSQL efímero y con
 * fecha simulada: los meses que no trabajó nunca reaparecen como deuda, y una
 * deuda real nunca se perdona sola.
 */
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { ec, prisma, PROCESS_TIME_ZONES, restoreClock, setNow } from "./finance-harness.mjs";
import { prisma as resetClient, resetDatabase } from "./prisma-test-db.mjs";
import { signInAs } from "./fakes/auth-session.mjs";

const { getReceivablesFromDb } = await import("../../src/lib/finance-transaction-service.ts");
const { getMonthlyFinancialSummaryFromDb } = await import("../../src/lib/finance-monthly-summary-service.ts");
const { getClientPauseBillingPlan, updateClient } = await import("../../src/actions/client-actions.ts");

const ADMIN = "cadmin0000000000000000001";
const CLIENT = "ccliente00000000000000001";
const ok = (result) => {
  assert.equal(result.success, true, result.error);
  return result.data;
};

function pauseTest(name, run) {
  for (const zone of PROCESS_TIME_ZONES) {
    test(`${name} [${zone}]`, async () => {
      process.env.TZ = zone;
      restoreClock();
      await resetDatabase();
      await prisma.user.create({
        data: { id: ADMIN, name: "Admin", email: "admin@totem.test", roleLegacy: "ADMIN", roleCode: "ADMIN" },
      });
      signInAs({ id: ADMIN, role: "ADMIN", roleLegacy: "ADMIN", roleCode: "ADMIN", name: "Admin", email: "admin@totem.test" });
      await prisma.client.create({
        data: {
          id: CLIENT, name: "Cliente", status: "ACTIVE", color: "#2563eb", monthlyRate: 140, paymentDay: 15,
          billingStartDate: new Date("2026-10-01T00:00:00.000Z"),
        },
      });
      await run();
    });
  }
}

afterEach(() => restoreClock());
after(async () => {
  await Promise.all([prisma.$disconnect(), resetClient.$disconnect()]);
});

const debts = async (period) =>
  Object.fromEntries(
    ok(await getReceivablesFromDb(ADMIN, period)).pendingTransactions.map((row) => [row.id.replace(`recurring-${CLIENT}-`, ""), row.amount])
  );
const plan = async (status) => {
  const { action, months } = ok(await getClientPauseBillingPlan(CLIENT, status));
  return [action, months.map(({ period, amount, waive }) => [period, amount, waive])];
};
const setStatus = async (status, waivedPeriods) => ok(await updateClient(CLIENT, { status, waivedPeriods }));
const exceptions = async () =>
  (await prisma.clientBillingException.findMany({ orderBy: [{ year: "asc" }, { month: "asc" }] })).map(
    (row) => `${row.year}-${row.month} ${row.type} ${row.reason}`
  );
const pay = (wallTime, amount = 140) =>
  prisma.transaction.create({
    data: { type: "INCOME", amount, status: "PAID", relatedClientId: CLIENT, createdAt: ec(wallTime), paidAt: ec(wallTime) },
  });

for (const dormant of ["PAUSED", "INACTIVE"]) {
  pauseTest(`${dormant}: avisa en el mismo mes y al volver no debe los meses que no trabajó`, async () => {
    await pay("2026-10-15 10:00:00");
    setNow(ec("2026-12-20 10:00:00"));
    // Se entera el 20 de diciembre, después del día de pago, y noviembre sí lo debe.
    assert.deepEqual(await plan(dormant), ["PAUSE", [["2026-11", 140, false], ["2026-12", 140, true]]]);
    await setStatus(dormant);
    if (dormant === "PAUSED") assert.deepEqual(await debts(), { "2026-11": 140 });

    setNow(ec("2027-02-10 10:00:00"));
    if (dormant === "PAUSED") assert.deepEqual(await debts(), { "2026-11": 140 });

    setNow(ec("2027-03-02 10:00:00"));
    assert.deepEqual(await plan("ACTIVE"), [
      "RESUME",
      [["2026-11", 140, false], ["2027-01", 140, true], ["2027-02", 140, true], ["2027-03", 140, false]],
    ]);
    await setStatus("ACTIVE");
    assert.deepEqual(await debts(), { "2026-11": 140, "2027-3": 140 });
    assert.deepEqual(await exceptions(), [
      "2026-12 SKIP Cliente en pausa", "2027-1 SKIP Cliente en pausa", "2027-2 SKIP Cliente en pausa",
    ]);
  });
}

pauseTest("pausar cobrando el mes en curso deja esa deuda y exonera desde el siguiente", async () => {
  await pay("2026-10-15 10:00:00");
  // Una pausa anterior ya cerrada no debe confundirse con la nueva.
  setNow(ec("2026-11-05 10:00:00"));
  await setStatus("PAUSED");
  setNow(ec("2026-12-01 10:00:00"));
  await setStatus("ACTIVE");

  setNow(ec("2026-12-28 10:00:00"));
  await setStatus("PAUSED", []);
  assert.deepEqual(await debts(), { "2026-12": 140 });
  assert.deepEqual(await exceptions(), ["2026-11 SKIP Cliente en pausa", "2027-1 SKIP Cliente en pausa"]);
  setNow(ec("2027-02-28 10:00:00"));
  assert.deepEqual(await debts(), { "2026-12": 140 });
  assert.deepEqual(await debts({ year: 2026, month: 12 }), { "2026-12": 140 });
});

pauseTest("pausar y reactivar el mismo mes no deja rastro ni mueve la deuda", async () => {
  await pay("2026-10-15 10:00:00");
  await pay("2026-11-15 10:00:00");
  setNow(ec("2026-12-10 10:00:00"));
  const before = await debts();
  for (const waived of [undefined, []]) {
    await setStatus("PAUSED", waived);
    assert.deepEqual(await plan("ACTIVE"), ["RESUME", [["2026-12", 140, false]]]);
    await setStatus("ACTIVE");
    assert.deepEqual(await debts(), before);
    assert.deepEqual(await exceptions(), []);
  }
});

pauseTest("un cliente parado antes de este cambio: se eligen los meses y nada se perdona sin decidirlo", async () => {
  await pay("2026-10-15 10:00:00");
  await prisma.client.update({ where: { id: CLIENT }, data: { status: "INACTIVE" } });
  setNow(ec("2027-02-10 10:00:00"));
  assert.deepEqual(await plan("ACTIVE"), [
    "RESUME",
    [["2026-11", 140, true], ["2026-12", 140, true], ["2027-01", 140, true], ["2027-02", 140, false]],
  ]);

  await setStatus("ACTIVE");
  assert.deepEqual(await debts(), { "2026-11": 140, "2026-12": 140, "2027-1": 140, "2027-2": 140 });

  await prisma.client.update({ where: { id: CLIENT }, data: { status: "INACTIVE" } });
  await setStatus("ACTIVE", ["2026-12", "2027-01", "2027-02"]);
  assert.deepEqual(await debts(), { "2026-11": 140 });
});

pauseTest("los meses pagados, cerrados o decididos no se ofrecen ni se tocan", async () => {
  await pay("2026-10-15 10:00:00", 60);
  await prisma.clientBillingException.create({
    data: { clientId: CLIENT, year: 2026, month: 11, type: "OVERRIDE_AMOUNT", overrideAmount: 70, reason: "Acuerdo" },
  });
  await prisma.clientMonthlyClosure.create({
    data: { clientId: CLIENT, year: 2026, month: 12, accrualStatus: "FULL", accruedAmount: 140, recommendation: "FULL", recommendationReason: "", evidenceSummary: "{}" },
  });
  setNow(ec("2026-12-20 10:00:00"));
  assert.deepEqual(await plan("PAUSED"), ["PAUSE", []]);
  const rejected = await updateClient(CLIENT, { status: "PAUSED", waivedPeriods: ["2026-10"] });
  assert.equal(rejected.success, false);
  assert.match(rejected.error, /octubre de 2026 ya no está pendiente/);
  assert.equal((await prisma.client.findUnique({ where: { id: CLIENT } })).status, "ACTIVE");

  await setStatus("PAUSED");
  setNow(ec("2027-02-10 10:00:00"));
  assert.deepEqual(await debts(), { "2026-10": 80, "2026-11": 70, "2026-12": 140 });
});

pauseTest("cambiar la tarifa en pausa o al volver no convierte la pausa en deuda", async () => {
  await pay("2026-10-15 10:00:00");
  setNow(ec("2026-12-10 10:00:00"));
  await setStatus("PAUSED");
  setNow(ec("2027-02-10 10:00:00"));
  ok(await updateClient(CLIENT, { monthlyRate: 160 }));
  assert.deepEqual(await debts(), { "2026-11": 140 });
  setNow(ec("2027-04-10 10:00:00"));
  ok(await updateClient(CLIENT, { status: "ACTIVE", monthlyRate: 200 }));
  assert.deepEqual(await debts(), { "2026-11": 140, "2027-4": 200 });
});

pauseTest("pausar no cambia los ingresos de un mes ya pagado", async () => {
  await pay("2026-10-15 10:00:00");
  setNow(ec("2026-12-20 10:00:00"));
  const income = async () => {
    const { executive } = ok(await getMonthlyFinancialSummaryFromDb("2026-10"));
    return [executive.recognizedRevenue, executive.collectedCash];
  };
  const before = await income();
  for (const status of ["PAUSED", "INACTIVE", "ACTIVE"]) {
    await setStatus(status);
    assert.deepEqual(await income(), before, status);
  }
});

pauseTest("dos clics a la vez producen el mismo resultado que uno", async () => {
  await pay("2026-10-15 10:00:00");
  setNow(ec("2026-12-20 10:00:00"));
  await Promise.all([setStatus("PAUSED"), setStatus("PAUSED")]);
  assert.deepEqual(await exceptions(), ["2026-12 SKIP Cliente en pausa"]);
});
