/**
 * Transición de año fuera del ciclo de cobro: tarifas, históricos, asistente,
 * horas trabajadas, contenido y secuenciales SRI. PostgreSQL efímero, fecha
 * simulada y ningún envío real (sin worker SRI, push ni Pusher).
 */
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { ec, prisma, PROCESS_TIME_ZONES, restoreClock, setNow } from "./finance-harness.mjs";
import { prisma as resetClient, resetDatabase } from "./prisma-test-db.mjs";
import { signInAs } from "./fakes/auth-session.mjs";

// Sin estas variables no hay worker al que avisar ni base SRI dedicada.
for (const name of ["SRI_PROCESS_URL", "SRI_PROCESS_SECRET", "SRI_DATABASE_URL", "SRI_AMBIENTE", "SRI_ALLOW_PRODUCTION"]) delete process.env[name];

const { getReceivablesFromDb } = await import("../../src/lib/finance-transaction-service.ts");
const { getMonthlyFinancialSummaryFromDb } = await import("../../src/lib/finance-monthly-summary-service.ts");
const { upsertClientMonthlyClosureFromDb } = await import("../../src/lib/finance-monthly-close-service.ts");
const { createMonthlyPaymentTransactions } = await import("../../src/lib/finance-logic.ts");
const profits = await import("../../src/lib/finance-profit-service.ts");
const finance = await import("../../src/actions/finance-actions.ts");
const { updateClient } = await import("../../src/actions/client-actions.ts");
const { getMonthlySalary, getWeeklyStats } = await import("../../src/actions/time-tracking.ts");
const { getContentDashboardData } = await import("../../src/actions/dashboard-actions.ts");
const { getCurrentMonthTaskSummary } = await import("../../src/actions/dashboard-task-actions.ts");
const { buildAnalysisTools } = await import("../../src/lib/assistant/analysis-tools.ts");
const { emitirFactura } = await import("../../src/services/facturacion/invoice-service.ts");
const { parsearClaveAcceso } = await import("../../src/lib/sri/clave-acceso.ts");
const { sriDisplayDate } = await import("../../src/lib/sri/ecuador-date.ts");

const ADMIN = "cadmin0000000000000000001";
const cuid = (name) => `c${name.toLowerCase().replace(/[^a-z0-9]/g, "")}`.padEnd(25, "0");
const ok = (result) => {
  assert.equal(result.success, true, result.error);
  return result.data;
};

function recurringClient(name, monthlyRate, extra = {}) {
  return prisma.client.create({
    data: {
      id: cuid(name), name, status: "ACTIVE", color: "#2563eb", monthlyRate, paymentDay: 1,
      billingStartDate: new Date("2026-11-01T00:00:00.000Z"), ...extra,
    },
  });
}

function rolloverTest(name, run) {
  for (const zone of PROCESS_TIME_ZONES) {
    test(`${name} [${zone}]`, async () => {
      process.env.TZ = zone;
      restoreClock();
      await resetDatabase();
      await prisma.user.create({
        data: { id: ADMIN, name: "Admin", email: "admin@totem.test", roleLegacy: "ADMIN", roleCode: "ADMIN", profitSharePercent: 100 },
      });
      signInAs({ id: ADMIN, role: "ADMIN", roleLegacy: "ADMIN", roleCode: "ADMIN", name: "Admin", email: "admin@totem.test" });
      await run();
    });
  }
}

afterEach(() => restoreClock());
after(async () => {
  await Promise.all([prisma.$disconnect(), resetClient.$disconnect()]);
});

const debts = async (client) =>
  Object.fromEntries(ok(await getReceivablesFromDb(ADMIN)).pendingTransactions.map((row) => [row.id.replace(`recurring-${client.id}-`, ""), row.amount]));

// ---------------------------------------------------------------------------
// Tarifas e históricos
// ---------------------------------------------------------------------------

rolloverTest("subir la tarifa en enero no cambia lo que se debe de meses anteriores ni un cierre", async () => {
  const client = await recurringClient("Tarifa", 500);
  setNow(ec("2026-12-05 10:00:00"));
  ok(await upsertClientMonthlyClosureFromDb({ clientId: client.id, year: 2026, month: 11, accrualStatus: "PARTIAL", accruedAmount: 450 }, ADMIN));

  setNow(ec("2027-01-02 10:00:00"));
  ok(await updateClient(client.id, { monthlyRate: 900 }));
  assert.deepEqual(await debts(client), { "2026-11": 450, "2026-12": 500, "2027-1": 900 });

  // Un segundo cambio en febrero congela enero con la tarifa que tenía enero.
  setNow(ec("2027-02-02 10:00:00"));
  ok(await updateClient(client.id, { monthlyRate: 1000 }));
  assert.deepEqual(await debts(client), { "2026-11": 450, "2026-12": 500, "2027-1": 900, "2027-2": 1000 });
});

rolloverTest("enero de años distintos no se mezcla y un mes vacío es válido", async () => {
  await prisma.transaction.createMany({
    data: [
      { id: cuid("ene26"), type: "INCOME", amount: 111, status: "PAID", createdAt: ec("2026-01-15 12:00:00"), paidAt: ec("2026-01-15 12:00:00") },
      { id: cuid("ene27"), type: "INCOME", amount: 222, status: "PAID", createdAt: ec("2027-01-15 12:00:00"), paidAt: ec("2027-01-15 12:00:00") },
    ],
  });
  setNow(ec("2028-01-20 10:00:00"));
  const collected = async (month) => ok(await getMonthlyFinancialSummaryFromDb(month)).executive.collectedCash;
  assert.deepEqual([await collected("2026-01"), await collected("2027-01"), await collected("2028-01")], [111, 222, 0]);
  const empty = ok(await getMonthlyFinancialSummaryFromDb("2028-01"));
  for (const [key, value] of Object.entries(empty.executive)) if (typeof value === "number") assert.ok(Number.isFinite(value), key);
});

rolloverTest("un registro histórico pagado sin fecha de cobro se cuenta en el mes en que se registró", async () => {
  await prisma.transaction.create({ data: { id: cuid("legado"), type: "INCOME", amount: 90, status: "PAID", createdAt: ec("2026-12-31 20:00:00") } });
  setNow(ec("2027-01-10 10:00:00"));
  assert.equal(ok(await getMonthlyFinancialSummaryFromDb("2026-12")).executive.collectedCash, 90);
  assert.equal(ok(await getMonthlyFinancialSummaryFromDb("2027-01")).executive.collectedCash, 0);
  assert.equal((await prisma.transaction.findUnique({ where: { id: cuid("legado") } })).paidAt, null);
});

rolloverTest("una distribución aprobada de diciembre no se recalcula por movimientos posteriores", async () => {
  await prisma.profitDistribution.create({
    data: {
      id: cuid("aprobada"), year: 2026, month: 12, status: "DRAFT", totalProfit: 1000, distributableAmount: 1000,
      items: { create: [{ userId: ADMIN, percent: 100, amount: 1000 }] },
    },
  });
  setNow(ec("2027-01-02 10:00:00"));
  ok(await profits.approveDistribution(cuid("aprobada")));
  ok(await finance.createExpense({ description: "Tardío", amount: 400, category: "OFICINA", date: "2026-12-30" }));
  await profits.createDraftDistribution(2026, 12);
  const stored = await prisma.profitDistribution.findUnique({ where: { id: cuid("aprobada") }, include: { items: true } });
  assert.deepEqual([stored.status, stored.totalProfit, stored.items[0].amount], ["APPROVED", 1000, 1000]);
  assert.equal(await prisma.profitDistribution.count(), 1);
});

rolloverTest("el cobro mensual programado se crea una vez por mes aunque el proceso corra a la vez", async () => {
  const client = await recurringClient("Programado", 300, { paymentDay: 31 });
  for (const [now, expected] of [["2026-12-31 23:59:59", 1], ["2027-01-01 00:00:00", 2], ["2027-02-01 00:00:00", 3]]) {
    setNow(ec(now));
    await Promise.all([createMonthlyPaymentTransactions(), createMonthlyPaymentTransactions()]);
    await createMonthlyPaymentTransactions();
    assert.equal(await prisma.transaction.count({ where: { relatedClientId: client.id } }), expected, now);
  }
  const rows = await prisma.transaction.findMany({ orderBy: { createdAt: "asc" } });
  assert.deepEqual(rows.map((row) => row.createdAt.toISOString()), ["2026-12-31T17:00:00.000Z", "2027-01-31T17:00:00.000Z", "2027-02-28T17:00:00.000Z"]);
});

// ---------------------------------------------------------------------------
// Asistente financiero
// ---------------------------------------------------------------------------

rolloverTest("el asistente informa los mismos cobros y deudas que el resumen y la cobranza", async () => {
  const [late, open] = [await recurringClient("Paga tarde", 600), await recurringClient("Debe", 400)];
  await prisma.client.updateMany({ data: { billingStartDate: new Date("2026-12-01T00:00:00.000Z") } });
  setNow(ec("2027-01-05 11:00:00"));
  ok(await finance.markRecurringAsPaid(`recurring-${late.id}-2026-12`, 600, { paidAt: "2027-01-04" }));

  const tools = buildAnalysisTools({ id: ADMIN, role: "ADMIN", name: "Admin" });
  const ask = (mes) => tools.cobrosClientes.execute({ mes }, { toolCallId: "prueba", messages: [] });
  const [december, january] = [await ask("2026-12"), await ask("2027-01")];
  assert.equal(december.resumen.montoCobrado, 0);
  assert.equal(january.resumen.montoCobrado, 600);
  assert.deepEqual(january.pagaron.map((row) => [row.cliente, row.ultimoPago]), [["Paga tarde", "2027-01-04"]]);
  assert.deepEqual(december.faltanPorPagar.map((row) => [row.cliente, row.monto]), [["Debe", 400]]);
  for (const [month, answer] of [["2026-12", december], ["2027-01", january]]) {
    assert.equal(answer.resumen.montoCobrado, ok(await getMonthlyFinancialSummaryFromDb(month)).executive.collectedCash);
  }
  assert.equal(january.resumen.montoPorCobrar, ok(await getReceivablesFromDb(ADMIN)).totalReceivable);
  assert.equal((await debts(open))["2026-12"], 400);
});

// ---------------------------------------------------------------------------
// Horas trabajadas
// ---------------------------------------------------------------------------

rolloverTest("las horas de la noche del 31 son de diciembre y la semana cruza el año", async () => {
  const entry = (startTime, hours) => ({ userId: ADMIN, startTime: ec(startTime), duration: hours * 3600, hourlyRate: 10, earnings: hours * 10, status: "COMPLETED" });
  await prisma.timeEntry.createMany({
    data: [entry("2026-12-28 09:00:00", 1), entry("2026-12-31 21:00:00", 2), entry("2027-01-01 08:00:00", 3), entry("2027-01-03 23:30:00", 4)],
  });
  setNow(ec("2026-12-31 22:30:00"));
  assert.equal(ok(await getMonthlySalary()).monthlyEarnings, 30);
  setNow(ec("2027-01-02 10:00:00"));
  assert.equal(ok(await getMonthlySalary()).monthlyEarnings, 70);

  const week = ok(await getWeeklyStats());
  assert.deepEqual(week.dailyStats.map((row) => [row.day, row.date, row.hours]), [
    ["Lunes", "2026-12-28", 1], ["Martes", "2026-12-29", 0], ["Miércoles", "2026-12-30", 0], ["Jueves", "2026-12-31", 2],
    ["Viernes", "2027-01-01", 3], ["Sábado", "2027-01-02", 0], ["Domingo", "2027-01-03", 4],
  ]);
  assert.equal(week.totalHours, 10);
});

// ---------------------------------------------------------------------------
// Contenido
// ---------------------------------------------------------------------------

rolloverTest("una publicación de enero conserva su fecha y solo cuenta en enero", async () => {
  const client = await recurringClient("Contenido", 0, { paymentDay: null });
  const task = (id, scheduledAt, status = "EDITING") => ({
    id: cuid(id), title: id, type: "REEL", status, clientId: client.id, scheduledAt: ec(scheduledAt), dueDate: ec(scheduledAt), createdAt: ec("2026-12-10 10:00:00"),
  });
  await prisma.contentTask.createMany({ data: [task("nochevieja", "2026-12-31 20:00:00"), task("enero", "2027-01-01 08:00:00"), task("reyes", "2027-01-05 20:00:00")] });

  const view = async (now) => {
    setNow(ec(now));
    const calendar = ok(await getContentDashboardData()).calendar.tasks.map((row) => row.title).toSorted();
    return [calendar, ok(await getCurrentMonthTaskSummary()).totalTasks];
  };
  assert.deepEqual(await view("2026-12-31 23:59:59"), [["nochevieja"], 1]);
  assert.deepEqual(await view("2027-01-01 00:00:00"), [["enero", "reyes"], 2]);
  // La tarea atrasada de diciembre sigue visible en la sala de guerra.
  assert.ok(ok(await getContentDashboardData()).warRoom.some((row) => row.title === "nochevieja"));
  assert.equal((await prisma.contentTask.findUnique({ where: { id: cuid("reyes") } })).scheduledAt.toISOString(), "2027-01-06T01:00:00.000Z");
});

// ---------------------------------------------------------------------------
// Facturación SRI (ambiente de pruebas, sin envío)
// ---------------------------------------------------------------------------

rolloverTest("los secuenciales del SRI continúan en el año nuevo y la fecha coincide con la clave de acceso", async () => {
  const client = await recurringClient("Fiscal", 0, { razonSocial: "CLIENTE DE PRUEBA", numeroIdentificacion: "9999999999", tipoIdentificacion: "05" });
  await prisma.companyConfig.create({ data: { ruc: "9999999999001", razonSocial: "EMISOR DE PRUEBA", direccionMatriz: "Quito", sriAmbiente: "1" } });
  await prisma.secuencialComprobante.create({ data: { tipoComprobante: "01", establecimiento: "001", puntoEmision: "001", ultimoSecuencial: 1235, siguiente: 1236 } });
  const emit = () => emitirFactura({ clientId: client.id, items: [{ codigo: "S1", descripcion: "Servicio", cantidad: 1, precioUnitario: 1, tipoIva: "4" }] });

  setNow(ec("2026-12-31 23:59:59.999"));
  const last = await emit();
  setNow(ec("2027-01-01 00:00:00.000"));
  const first = await emit();
  const parallel = await Promise.all([emit(), emit(), emit()]);

  assert.equal(last.secuencial, "001-001-000001236");
  assert.equal(first.secuencial, "001-001-000001237");
  assert.deepEqual(parallel.map((row) => row.secuencial).toSorted(), ["001-001-000001238", "001-001-000001239", "001-001-000001240"]);
  assert.equal(parsearClaveAcceso(last.claveAcceso).fecha, "31122026");
  assert.equal(parsearClaveAcceso(first.claveAcceso).fecha, "01012027");
  for (const invoice of [last, first, ...parallel]) {
    assert.equal(sriDisplayDate(invoice.fechaEmision).replaceAll("/", ""), parsearClaveAcceso(invoice.claveAcceso).fecha);
    assert.equal(invoice.estado, "PENDIENTE_FIRMA");
  }
  assert.equal(await prisma.secuencialComprobante.count(), 1);
});

rolloverTest("si la medianoche pasa mientras se emite, la fecha guardada sigue siendo la de la clave", async () => {
  const client = await recurringClient("Fiscal", 0, { razonSocial: "CLIENTE DE PRUEBA", numeroIdentificacion: "9999999999", tipoIdentificacion: "05" });
  await prisma.companyConfig.create({ data: { ruc: "9999999999001", razonSocial: "EMISOR DE PRUEBA", direccionMatriz: "Quito", sriAmbiente: "1" } });
  setNow(ec("2026-12-31 23:59:59.999"));
  // El reloj avanza en cuanto se abre la transacción que guarda la factura.
  const open = prisma.$transaction;
  const { db: sriDb } = await import("../../src/lib/sri/database.ts");
  const original = sriDb.$transaction.bind(sriDb);
  sriDb.$transaction = (...args) => {
    setNow(ec("2027-01-01 00:00:00.500"));
    return original(...args);
  };
  try {
    const invoice = await emitirFactura({ clientId: client.id, items: [{ codigo: "S1", descripcion: "Servicio", cantidad: 1, precioUnitario: 1, tipoIva: "4" }] });
    assert.equal(parsearClaveAcceso(invoice.claveAcceso).fecha, "31122026");
    assert.equal(sriDisplayDate(invoice.fechaEmision), "31/12/2026");
  } finally {
    sriDb.$transaction = open;
  }
});
