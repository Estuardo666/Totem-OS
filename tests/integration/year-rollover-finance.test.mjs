/**
 * Transición de año en finanzas, contra PostgreSQL efímero y con fecha simulada.
 * Cada caso se repite con el proceso en cuatro zonas horarias: el resultado debe
 * depender de Ecuador, nunca del servidor.
 */
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { ec, prisma, PROCESS_TIME_ZONES, restoreClock, setNow } from "./finance-harness.mjs";
import { prisma as resetClient, resetDatabase } from "./prisma-test-db.mjs";
import { signInAs } from "./fakes/auth-session.mjs";

const { getReceivablesFromDb } = await import("../../src/lib/finance-transaction-service.ts");
const { getFinanceDashboardPeriodSnapshotsFromDb, getMonthlyFinancialSummaryFromDb } = await import("../../src/lib/finance-monthly-summary-service.ts");
const { getClientMonthlyClosuresFromDb } = await import("../../src/lib/finance-monthly-close-service.ts");
const {
  getExpensesStatsFromDb,
  getFinancialStatsFromDb,
  getGlobalProfitabilityStatsFromDb,
} = await import("../../src/lib/finance-reporting-service.ts");
const profits = await import("../../src/lib/finance-profit-service.ts");
const fund = await import("../../src/lib/finance-emergency-fund-service.ts");
const actions = await import("../../src/actions/finance-actions.ts");
const { getHonorariosOverview } = await import("../../src/actions/finance-honorarios-actions.ts");
const { buildAnalysisTools } = await import("../../src/lib/assistant/analysis-tools.ts");

const ADMIN = "cadmin0000000000000000001";
const EDITOR = "ceditor000000000000000001";
const JAN_1_CALENDAR = new Date("2027-01-01T00:00:00.000Z");

const cuid = (name) => `c${name.toLowerCase().replace(/[^a-z0-9]/g, "")}`.padEnd(25, "0");

async function seedPeople() {
  await prisma.user.createMany({
    data: [
      { id: ADMIN, name: "Admin", email: "admin@totem.test", roleLegacy: "ADMIN", roleCode: "ADMIN", profitSharePercent: 50 },
      { id: EDITOR, name: "Editor", email: "editor@totem.test", roleLegacy: "EDITOR", roleCode: "EDITOR", profitSharePercent: 50, baseSalary: 300 },
    ],
  });
  signInAs({ id: ADMIN, role: "ADMIN", roleCode: "ADMIN", name: "Admin", email: "admin@totem.test" });
}

function recurringClient(name, monthlyRate, extra = {}) {
  return prisma.client.create({
    data: {
      id: cuid(name),
      name,
      status: "ACTIVE",
      color: "#2563eb",
      monthlyRate,
      paymentDay: 1,
      billingStartDate: new Date("2026-12-01T00:00:00.000Z"),
      ...extra,
    },
  });
}

/** Un caso por zona horaria del proceso, siempre con la base vacía. */
function rolloverTest(name, run) {
  for (const zone of PROCESS_TIME_ZONES) {
    test(`${name} [${zone}]`, async () => {
      process.env.TZ = zone;
      restoreClock();
      await resetDatabase();
      await seedPeople();
      await run();
    });
  }
}

const ok = (result) => {
  assert.equal(result.success, true, result.error);
  return result.data;
};
const amountOf = (client, receivables) =>
  receivables.pendingTransactions.filter((entry) => entry.clientName === client).map((entry) => [entry.id, entry.amount]);

afterEach(() => restoreClock());
after(async () => {
  await Promise.all([prisma.$disconnect(), resetClient.$disconnect()]);
});

// ---------------------------------------------------------------------------
// Gastos del día 1
// ---------------------------------------------------------------------------

rolloverTest("un gasto del 1 de enero cuenta solo en enero en todos los reportes", async () => {
  setNow(ec("2027-01-10 12:00:00"));
  await prisma.expense.create({ data: { description: "Día 1", amount: 150, category: "OFICINA", date: JAN_1_CALENDAR } });
  await prisma.expense.create({ data: { description: "Fin de año", amount: 100, category: "OFICINA", date: new Date("2026-12-31T00:00:00.000Z") } });

  const december = ok(await getExpensesStatsFromDb({ month: "2026-12" }));
  const january = ok(await getExpensesStatsFromDb({ month: "2027-01" }));
  assert.equal(december.totalExpensesThisMonth, 100);
  assert.equal(january.totalExpensesThisMonth, 150);
  assert.equal(january.previousMonthTotal, 100);

  assert.equal(ok(await getFinancialStatsFromDb()).totalExpenses, 150);
  assert.equal(ok(await getMonthlyFinancialSummaryFromDb("2026-12")).executive.operatingExpenses, 100);
  assert.equal(ok(await getMonthlyFinancialSummaryFromDb("2027-01")).executive.operatingExpenses, 150);
  assert.equal(ok(await profits.getProfitPreview(2026, 12)).totalExpensesPaid, 100);
  assert.equal(ok(await profits.getProfitPreview(2027, 1)).totalExpensesPaid, 150);
  assert.equal(ok(await actions.getCajaDelMes(12, 2026)).gastos, 100);
  assert.equal(ok(await actions.getCajaDelMes(1, 2027)).gastos, 150);

  const months = ok(await actions.getAvailableExpenseMonths()).map((month) => month.value);
  assert.deepEqual(months.toSorted(), ["2026-12", "2027-01"]);
});

rolloverTest("la rentabilidad global separa diciembre de enero", async () => {
  setNow(ec("2027-01-10 12:00:00"));
  await prisma.expense.create({ data: { description: "Día 1", amount: 150, category: "OFICINA", date: JAN_1_CALENDAR, reimbursed: true } });
  const { monthlyData } = ok(await getGlobalProfitabilityStatsFromDb());
  const byMonth = Object.fromEntries(monthlyData.map((month) => [month.monthKey, month.expenses]));
  assert.equal(byMonth["2026-12"], 0);
  assert.equal(byMonth["2027-01"], 150);
});

// ---------------------------------------------------------------------------
// Cobros aplicados a su mes
// ---------------------------------------------------------------------------

rolloverTest("la factura pagada del 1 de enero no salda diciembre", async () => {
  setNow(ec("2027-01-05 09:00:00"));
  const client = await recurringClient("Recurrente", 100);
  await prisma.invoice.create({
    data: { clientId: client.id, amount: 100, status: "PAID", generatedAt: JAN_1_CALENDAR, paidAt: ec("2027-01-02 10:00:00") },
  });

  const receivables = ok(await getReceivablesFromDb(ADMIN));
  assert.deepEqual(amountOf("Recurrente", receivables), [[`recurring-${client.id}-2026-12`, 100]]);
  assert.match(receivables.pendingTransactions[0].description, /diciembre de 2026/);

  // Vista al cierre de diciembre: la factura de enero todavía no existe.
  const closing = ok(await getReceivablesFromDb(ADMIN, { year: 2026, month: 12 }));
  assert.deepEqual(amountOf("Recurrente", closing), [[`recurring-${client.id}-2026-12`, 100]]);

  const paid = async (year, month) =>
    ok(await getClientMonthlyClosuresFromDb(year, month)).items.find((item) => item.clientId === client.id).paidThisMonth;
  assert.equal(await paid(2026, 12), 0);
  assert.equal(await paid(2027, 1), 100);
});

rolloverTest("un abono parcial conserva el saldo en el mes que corresponde", async () => {
  setNow(ec("2026-12-20 09:00:00"));
  const client = await recurringClient("Parcial", 600);
  const id = `recurring-${client.id}-2026-12`;
  ok(await actions.markRecurringAsPaid(id, 200, { paidAt: "2026-12-20", settlesPeriod: false }));

  setNow(ec("2027-01-04 09:00:00"));
  assert.deepEqual(amountOf("Parcial", ok(await getReceivablesFromDb(ADMIN))), [
    [id, 400],
    [`recurring-${client.id}-2027-1`, 600],
  ]);
  ok(await actions.markRecurringAsPaid(id, 400, { paidAt: "2027-01-04" }));
  assert.deepEqual(amountOf("Parcial", ok(await getReceivablesFromDb(ADMIN))), [[`recurring-${client.id}-2027-1`, 600]]);

  // Una sola obligación de 600: devengo en diciembre, caja repartida.
  const december = ok(await getMonthlyFinancialSummaryFromDb("2026-12"));
  const january = ok(await getMonthlyFinancialSummaryFromDb("2027-01"));
  assert.equal(december.executive.recognizedRevenue, 600);
  assert.equal(december.executive.collectedCash, 200);
  assert.equal(january.executive.collectedCash, 400);
  assert.equal(january.treasury.collectedFromPriorPeriods, 400);
});

rolloverTest("dos clics simultáneos no cobran dos veces la misma mensualidad", async () => {
  setNow(ec("2027-01-04 09:00:00"));
  const client = await recurringClient("Doble clic", 600);
  const id = `recurring-${client.id}-2026-12`;
  const results = await Promise.all([
    actions.markRecurringAsPaid(id, 600, { paidAt: "2027-01-04" }),
    actions.markRecurringAsPaid(id, 600, { paidAt: "2027-01-04" }),
  ]);
  assert.ok(results.some((result) => result.success));
  const invoices = await prisma.invoice.findMany({ where: { clientId: client.id } });
  assert.equal(invoices.length, 1);
  assert.equal(await prisma.clientBillingException.count({ where: { clientId: client.id } }), 1);
});

rolloverTest("el día de pago 31 vence el último día de febrero y las deudas cruzan años", async () => {
  setNow(ec("2028-03-02 09:00:00"));
  const client = await recurringClient("Multianual", 50, { paymentDay: 31, billingStartDate: new Date("2026-11-01T00:00:00.000Z") });
  const entries = ok(await getReceivablesFromDb(ADMIN)).pendingTransactions;
  assert.equal(entries.length, 17);
  assert.equal(new Set(entries.map((entry) => entry.id)).size, 17);
  const due = (period) => entries.find((entry) => entry.id === `recurring-${client.id}-${period}`).date.toISOString().slice(0, 10);
  assert.equal(due("2027-2"), "2027-02-28");
  assert.equal(due("2028-2"), "2028-02-29");
  assert.equal(entries.find((entry) => entry.id.endsWith("2028-2")).daysOverdue, 2);
});

// ---------------------------------------------------------------------------
// Fecha de cobro
// ---------------------------------------------------------------------------

rolloverTest("editar de pendiente a pagado registra la fecha de cobro y no la mueve después", async () => {
  setNow(ec("2027-01-05 10:00:00"));
  const pending = (id, extra = {}) =>
    prisma.transaction.create({ data: { id: cuid(id), type: "INCOME", amount: 500, status: "PENDING", createdAt: ec("2026-12-15 12:00:00"), ...extra } });

  const edited = await pending("editada");
  assert.equal(ok(await actions.updateTransaction(edited.id, { status: "PAID" })).paidAt?.toISOString(), ec("2027-01-05 10:00:00").toISOString());

  const dated = await pending("confecha");
  assert.equal(ok(await actions.updateTransaction(dated.id, { status: "PAID", paidAt: "2027-01-03" })).paidAt?.toISOString(), ec("2027-01-03 12:00:00").toISOString());

  setNow(ec("2027-02-10 10:00:00"));
  assert.equal(ok(await actions.updateTransaction(edited.id, { amount: 510 })).paidAt?.toISOString(), ec("2027-01-05 10:00:00").toISOString());
  assert.equal(ok(await actions.markTransactionAsPaid(edited.id)).paidAt?.toISOString(), ec("2027-01-05 10:00:00").toISOString());

  // Histórico pagado sin fecha: no se le inventa una.
  const legacy = await pending("historica", { status: "PAID" });
  assert.equal(ok(await actions.updateTransaction(legacy.id, { description: "Editada" })).paidAt, null);
  assert.equal(ok(await actions.markTransactionAsPaid(legacy.id)).paidAt, null);

  // Volver a pendiente deja de ser un cobro.
  assert.equal(ok(await actions.updateTransaction(edited.id, { status: "PENDING" })).paidAt, null);
});

rolloverTest("marcar como pagada devuelve el registro completo y avisa una sola vez", async () => {
  setNow(ec("2027-01-05 10:00:00"));
  const honorario = await prisma.transaction.create({
    data: { id: cuid("honorario"), type: "HONORARIOS", amount: 300, status: "PENDING", userId: EDITOR, createdAt: ec("2026-12-31 12:00:00") },
  });
  const results = await Promise.all([1, 2, 3].map(() => actions.markTransactionAsPaid(honorario.id)));
  for (const result of results) assert.equal(ok(result).paidAt?.toISOString(), ec("2027-01-05 10:00:00").toISOString());
  assert.equal(await prisma.notification.count({ where: { userId: EDITOR } }), 1);

  const cancelled = await prisma.transaction.create({ data: { id: cuid("anulada"), type: "INCOME", amount: 1, status: "CANCELLED" } });
  assert.equal((await actions.markTransactionAsPaid(cancelled.id)).success, false);
  assert.equal((await prisma.transaction.findUnique({ where: { id: cancelled.id } })).status, "CANCELLED");
});

rolloverTest("los pagos masivos registran la fecha y respetan la de los ya pagados", async () => {
  setNow(ec("2027-01-05 10:00:00"));
  const before = ec("2026-12-20 12:00:00");
  await prisma.transaction.createMany({
    data: [
      { id: cuid("masivo1"), type: "INCOME", amount: 10, status: "PENDING", createdAt: ec("2026-12-15 12:00:00") },
      { id: cuid("masivo2"), type: "INCOME", amount: 20, status: "PAID", createdAt: ec("2026-12-15 12:00:00"), paidAt: before },
    ],
  });
  ok(await actions.bulkUpdateTransactionStatus([cuid("masivo1"), cuid("masivo2")], "PAID"));
  const rows = await prisma.transaction.findMany({ orderBy: { amount: "asc" } });
  assert.deepEqual(rows.map((row) => row.paidAt?.toISOString()), [ec("2027-01-05 10:00:00").toISOString(), before.toISOString()]);
});

rolloverTest("una factura conserva su primera fecha de cobro", async () => {
  setNow(ec("2027-01-05 10:00:00"));
  const client = await recurringClient("Proyecto", 0, { paymentDay: null });
  const invoice = await prisma.invoice.create({ data: { clientId: client.id, amount: 80, status: "PENDING", generatedAt: new Date("2026-12-10T00:00:00.000Z") } });
  assert.equal(ok(await actions.markInvoiceAsPaid(invoice.id, "2027-01-02")).paidAt?.toISOString(), ec("2027-01-02 12:00:00").toISOString());
  setNow(ec("2027-03-01 10:00:00"));
  assert.equal(ok(await actions.markInvoiceAsPaid(invoice.id)).paidAt?.toISOString(), ec("2027-01-02 12:00:00").toISOString());
  assert.equal(ok(await actions.updateInvoice(invoice.id, { amount: 81 })).paidAt?.toISOString(), ec("2027-01-02 12:00:00").toISOString());
  assert.equal(ok(await actions.updateInvoice(invoice.id, { status: "PENDING" })).paidAt, null);
  assert.equal((await prisma.invoice.findUnique({ where: { id: invoice.id } })).generatedAt.toISOString(), "2026-12-10T00:00:00.000Z");
});

rolloverTest("un período futuro o una fecha imposible se rechazan en vez de caer en el mes actual", async () => {
  setNow(ec("2026-12-28 10:00:00"));
  const base = { type: "INCOME", amount: 100, status: "PAID" };
  for (const extra of [{ periodMonth: "2027-01" }, { paidAt: "2026-02-30" }, { paidAt: "2027-01-02" }]) {
    const result = await actions.createTransaction({ ...base, ...extra });
    assert.equal(result.success, false, JSON.stringify(extra));
    assert.ok(result.error);
  }
  assert.equal(await prisma.transaction.count(), 0);
});

rolloverTest("un cobro registrado en el último milisegundo del año es de diciembre", async () => {
  for (const [instant, income] of [
    ["2026-12-31 19:00:00.000", 700],
    ["2026-12-31 23:59:59.999", 700],
    ["2027-01-01 00:00:00.000", 0],
    ["2027-01-01 00:00:00.001", 0],
  ]) {
    await prisma.transaction.deleteMany();
    setNow(ec(instant));
    ok(await actions.createTransaction({ type: "INCOME", amount: 700, status: "PAID" }));
    setNow(ec("2027-01-10 12:00:00"));
    const december = ok(await getMonthlyFinancialSummaryFromDb("2026-12")).executive.collectedCash;
    const january = ok(await getMonthlyFinancialSummaryFromDb("2027-01")).executive.collectedCash;
    assert.deepEqual([december, january], [income, 700 - income], instant);
  }
});

// ---------------------------------------------------------------------------
// Honorarios
// ---------------------------------------------------------------------------

rolloverTest("el salario de diciembre pagado en enero salda diciembre y sale de la caja de enero", async () => {
  setNow(ec("2027-01-05 10:00:00"));
  ok(await actions.processSalaryPayment({ recipientUserId: EDITOR, amount: 300, month: 12, year: 2026 }));
  const report = async (month, year) => ok(await actions.getSettlementReport(month, year)).find((row) => row.userId === EDITOR);
  assert.equal((await report(12, 2026)).paidSoFar, 300);
  assert.equal((await report(1, 2027)).paidSoFar, 0);
  const overview = async (month, year) => ok(await getHonorariosOverview(month, year)).find((row) => row.userId === EDITOR).paidThisMonth;
  assert.equal(await overview(12, 2026), 300);
  assert.equal(await overview(1, 2027), 0);
  assert.equal(ok(await getMonthlyFinancialSummaryFromDb("2026-12")).treasury.paidCashOut, 0);
  assert.equal(ok(await getMonthlyFinancialSummaryFromDb("2027-01")).treasury.paidCashOut, 300);
});

rolloverTest("un honorario pagado el 31 de diciembre y registrado en enero sale de la caja de diciembre", async () => {
  setNow(ec("2027-01-08 10:00:00"));
  const honorario = { type: "HONORARIOS", amount: 250, status: "PAID", userId: EDITOR, periodMonth: "2026-12" };
  ok(await actions.createTransaction({ ...honorario, paidAt: "2026-12-31" }));

  const caja = async (month, year) => ok(await actions.getCajaDelMes(month, year)).honorarios;
  assert.deepEqual([await caja(12, 2026), await caja(1, 2027)], [250, 0]);
  const cashOut = async (month) => ok(await getMonthlyFinancialSummaryFromDb(month)).treasury.paidCashOut;
  assert.deepEqual([await cashOut("2026-12"), await cashOut("2027-01")], [250, 0]);
  const overview = async (month, year) => ok(await getHonorariosOverview(month, year)).find((row) => row.userId === EDITOR).paidThisMonth;
  assert.deepEqual([await overview(12, 2026), await overview(1, 2027)], [250, 0]);
});

// ---------------------------------------------------------------------------
// Utilidades y fondo
// ---------------------------------------------------------------------------

rolloverTest("la distribución de diciembre se paga una sola vez aunque haya dos clics en enero", async () => {
  setNow(ec("2027-01-08 10:00:00"));
  const distribution = await prisma.profitDistribution.create({
    data: {
      id: cuid("distribucion"), year: 2026, month: 12, status: "DRAFT", totalProfit: 1000, distributableAmount: 1000,
      items: { create: [{ userId: ADMIN, percent: 50, amount: 500 }, { userId: EDITOR, percent: 50, amount: 500 }] },
    },
  });
  const approvals = await Promise.all([profits.approveDistribution(distribution.id), profits.approveDistribution(distribution.id)]);
  assert.equal(approvals.filter((result) => result.success).length, 1);

  const payments = await Promise.all([1, 2, 3].map(() => profits.payDistribution(distribution.id)));
  assert.equal(payments.filter((result) => result.success).length, 1);

  const payouts = await prisma.transaction.findMany({ where: { type: "HONORARIOS" } });
  assert.equal(payouts.length, 2);
  assert.ok(payouts.every((row) => row.paidAt?.toISOString() === ec("2027-01-08 10:00:00").toISOString()));
  assert.ok(payouts.every((row) => row.description === "Utilidad diciembre 2026" || /Diciembre 2026/i.test(row.description)));
  const stored = await prisma.profitDistribution.findUnique({ where: { id: distribution.id } });
  assert.deepEqual([stored.year, stored.month, stored.status, stored.totalProfit], [2026, 12, "PAID", 1000]);
  assert.equal((await profits.deleteProfitDistribution(distribution.id)).success, false);
});

rolloverTest("el fondo de emergencia continúa en el año nuevo y no pierde aportes simultáneos", async () => {
  setNow(ec("2026-12-30 10:00:00"));
  ok(await fund.recordContribution({ amount: 3000, year: 2026, month: 12, authorizedByUserId: ADMIN }));
  setNow(ec("2027-01-02 10:00:00"));
  assert.equal(ok(await fund.getEmergencyFundBalance()).balance, 3000);

  await Promise.all([1, 2, 3, 4].map(() => fund.recordContribution({ amount: 100, year: 2027, month: 1, authorizedByUserId: ADMIN })));
  assert.equal(ok(await fund.getEmergencyFundBalance()).balance, 3400);

  const withdrawal = ok(await fund.requestWithdrawal({ amount: 400, year: 2027, month: 1, reason: "Prueba" }));
  const executions = await Promise.all([fund.executeWithdrawal(withdrawal.id), fund.executeWithdrawal(withdrawal.id)]);
  assert.equal(executions.filter((result) => result.success).length, 1);
  assert.equal(await prisma.transaction.count({ where: { type: "EXPENSE" } }), 1);
  assert.equal(ok(await fund.getEmergencyFundBalance()).balance, 3000);
});

// ---------------------------------------------------------------------------
// Simulación integral (escenario de la solicitud)
// ---------------------------------------------------------------------------

rolloverTest("simulación del cambio de año: cada módulo informa las mismas cifras", async () => {
  const project = { paymentDay: null };
  const client = {};
  for (const name of ["Cliente A", "Cliente B", "Cliente C", "Cliente D"]) client[name] = await recurringClient(name, 0, project);

  setNow(ec("2026-12-18 11:00:00"));
  const income = (name, amount, status, extra = {}) =>
    actions.createTransaction({ type: "INCOME", amount, status, description: name, clientId: client[name].id, relatedClientId: client[name].id, ...extra });
  ok(await income("Cliente A", 500, "PAID"));
  ok(await income("Cliente B", 600, "PENDING"));
  ok(await income("Cliente C", 400, "PENDING"));
  ok(await actions.createExpense({ description: "31 dic", amount: 100, category: "OFICINA", date: "2026-12-31" }));
  ok(await actions.createExpense({ description: "Adelantado", amount: 80, category: "TRANSPORTE", date: "2026-12-22", paidByUserIds: [EDITOR] }));
  ok(await fund.recordContribution({ amount: 3000, year: 2026, month: 11, authorizedByUserId: ADMIN }));

  setNow(ec("2027-01-05 11:00:00"));
  const pendingB = await prisma.transaction.findFirst({ where: { relatedClientId: client["Cliente B"].id } });
  ok(await actions.markTransactionAsPaid(pendingB.id));
  ok(await income("Cliente D", 700, "PAID"));
  ok(await actions.createExpense({ description: "1 ene", amount: 150, category: "OFICINA", date: "2027-01-01" }));
  ok(await actions.createTransaction({ type: "HONORARIOS", amount: 300, status: "PAID", userId: EDITOR, periodMonth: "2026-12" }));

  setNow(ec("2027-01-10 11:00:00"));
  const december = ok(await getMonthlyFinancialSummaryFromDb("2026-12"));
  const january = ok(await getMonthlyFinancialSummaryFromDb("2027-01"));

  // Resumen mensual y tesorería
  assert.equal(december.executive.collectedCash, 500);
  assert.equal(january.executive.collectedCash, 1300);
  assert.equal(january.treasury.collectedFromPriorPeriods, 600);
  // Regla vigente: una transacción se reconoce al cobrarse; los 400 de C siguen en cartera.
  assert.equal(december.executive.recognizedRevenue, 1100);
  assert.equal(january.executive.recognizedRevenue, 700);
  assert.equal(december.executive.honorarios, 300);
  assert.equal(january.treasury.pendingReimbursements, 80);
  assert.equal(december.treasury.paidCashOut, 100);
  assert.equal(january.treasury.paidCashOut, 450);

  // Cobranza
  const receivables = ok(await getReceivablesFromDb(ADMIN));
  assert.equal(receivables.totalReceivable, 400);
  assert.deepEqual(receivables.pendingTransactions.map((entry) => entry.clientName), ["Cliente C"]);

  // Reporte de gastos: 100 de la empresa + 80 adelantados en diciembre
  assert.equal(ok(await getExpensesStatsFromDb({ month: "2026-12" })).totalExpensesThisMonth, 180);
  assert.equal(ok(await getExpensesStatsFromDb({ month: "2027-01" })).totalExpensesThisMonth, 150);

  // Caja del mes y utilidades
  const cajaDecember = ok(await actions.getCajaDelMes(12, 2026));
  const cajaJanuary = ok(await actions.getCajaDelMes(1, 2027));
  assert.deepEqual([cajaDecember.ingresos, cajaDecember.honorarios], [500, 0]);
  assert.deepEqual([cajaJanuary.ingresos, cajaJanuary.gastos, cajaJanuary.honorarios], [1300, 150, 300]);
  const previewDecember = ok(await profits.getProfitPreview(2026, 12));
  const previewJanuary = ok(await profits.getProfitPreview(2027, 1));
  assert.deepEqual([previewDecember.collectedCash, previewDecember.totalExpensesPaid, previewDecember.totalHonorariosPaid], [500, 180, 0]);
  assert.deepEqual([previewJanuary.collectedCash, previewJanuary.totalExpensesPaid, previewJanuary.totalHonorariosPaid], [1300, 150, 300]);

  // Dashboard: ingresos por devengo (enero = 700) y reembolsos de cualquier mes
  const dashboard = ok(await getFinancialStatsFromDb());
  assert.equal(dashboard.totalIncome, 700);
  assert.equal(dashboard.pendingReimbursements, 80);

  // Reportes históricos, por devengo: gastos de cada mes más sus honorarios
  const history = Object.fromEntries(ok(await getGlobalProfitabilityStatsFromDb()).monthlyData.map((row) => [row.monthKey, row.expenses]));
  assert.deepEqual([history["2026-12"], history["2027-01"]], [180 + 300, 150]);

  // Exportación CSV: el panel la arma en el navegador con estas filas por cliente
  const snapshots = ok(await getFinanceDashboardPeriodSnapshotsFromDb(["2026-12", "2027-01"]));
  const collectedRows = snapshots.map((snapshot) =>
    Object.fromEntries(snapshot.clients.filter((row) => row.collectedCash > 0).map((row) => [row.name, row.collectedCash])));
  assert.deepEqual(collectedRows, [{ "Cliente A": 500 }, { "Cliente B": 600, "Cliente D": 700 }]);

  // Asistente financiero
  const { cobrosClientes } = buildAnalysisTools({ id: ADMIN, role: "ADMIN", name: "Admin" });
  const answers = [];
  for (const mes of ["2026-12", "2027-01"]) answers.push(await cobrosClientes.execute({ mes }, { toolCallId: "prueba", messages: [] }));
  assert.deepEqual(answers.map((answer) => answer.resumen.montoCobrado), [500, 1300]);
  assert.equal(answers[1].resumen.montoPorCobrar, 400);

  // Fondo y duplicados
  assert.equal(ok(await fund.getEmergencyFundBalance()).balance, 3000);
  assert.equal(await prisma.transaction.count(), 5);
  assert.equal(await prisma.expense.count(), 3);
});
