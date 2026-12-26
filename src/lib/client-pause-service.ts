/**
 * Pausas de clientes con mensualidad.
 *
 * Pausar un cliente (o pasarlo a inactivo) deja una exoneración con el motivo
 * `PAUSE_REASON` en el primer mes que ya no se cobra. Mientras siga en pausa,
 * los meses siguientes tampoco se cobran. Al reactivarlo, esos meses quedan
 * exonerados uno por uno y no reaparecen como deuda.
 */
import type { Prisma } from "@prisma/client";
import {
  calendarDateBeforeWhere,
  calendarPeriod,
  comparePeriods,
  currentPeriod,
  instantPeriod,
  parsePeriod,
  periodKey,
  periodLabel,
  periodRange,
  shiftPeriod,
  type Period,
} from "./finance-periods.ts";
import {
  firstBillingPeriod,
  isDormantStatus,
  PAUSE_REASON,
  pausedPeriods,
  periodsBetween,
  RATE_FREEZE_REASON,
  recurringCharge,
} from "./finance-recurring.ts";

type Reader = Pick<
  Prisma.TransactionClient,
  "client" | "invoice" | "transaction" | "clientBillingException" | "clientMonthlyClosure"
>;

export type PauseBillingMonth = {
  /** "2026-12" */
  period: string;
  label: string;
  amount: number;
  /** Propuesta: exonerar el mes. El usuario puede cambiarla. */
  waive: boolean;
};

export type PauseBillingPlan = {
  action: "PAUSE" | "RESUME" | "NONE";
  months: PauseBillingMonth[];
};

const isPauseRow = (row: { type: string; reason: string }) => row.type === "SKIP" && row.reason === PAUSE_REASON;

/** Primer mes de la pausa en curso de cada cliente. */
export async function getPauseStarts(
  reader: Pick<Reader, "clientBillingException">,
  clientIds: string[]
): Promise<Map<string, Period>> {
  if (clientIds.length === 0) return new Map();
  const rows = await reader.clientBillingException.findMany({
    where: { clientId: { in: clientIds }, type: "SKIP", reason: PAUSE_REASON },
    select: { clientId: true, year: true, month: true },
    orderBy: [{ year: "asc" }, { month: "asc" }],
  });
  return new Map(rows.map(({ clientId, year, month }) => [clientId, { year, month }]));
}

async function loadBillingState(reader: Reader, clientId: string, nextStatus: string) {
  const client = await reader.client.findUniqueOrThrow({
    where: { id: clientId },
    select: { status: true, monthlyRate: true, paymentDay: true, billingStartDate: true, createdAt: true },
  });
  const wasDormant = isDormantStatus(client.status);
  const willBeDormant = isDormantStatus(nextStatus);
  if (wasDormant === willBeDormant || !client.paymentDay || client.monthlyRate <= 0) return null;

  const current = currentPeriod();
  const { end } = periodRange(current);
  const [exceptions, closures, invoices, transactions] = await Promise.all([
    reader.clientBillingException.findMany({ where: { clientId } }),
    reader.clientMonthlyClosure.findMany({ where: { clientId }, select: { year: true, month: true } }),
    reader.invoice.findMany({
      where: { clientId, status: "PAID", ...calendarDateBeforeWhere("generatedAt", end) },
      select: { generatedAt: true },
    }),
    reader.transaction.findMany({
      where: {
        type: "INCOME",
        status: "PAID",
        createdAt: { lt: end },
        OR: [{ relatedClientId: clientId }, { relatedClientId: null, clientId }],
      },
      select: { createdAt: true },
    }),
  ]);

  const exceptionByPeriod = new Map(exceptions.map((row) => [periodKey(row), row]));
  const closed = new Set(closures.map(periodKey));
  const paid = new Set([
    ...invoices.map((row) => periodKey(calendarPeriod(row.generatedAt))),
    ...transactions.map((row) => periodKey(instantPeriod(row.createdAt))),
  ]);
  const pausedFrom = wasDormant
    ? exceptions.filter(isPauseRow).map(({ year, month }) => ({ year, month })).sort(comparePeriods).at(-1) ?? null
    : null;

  // Solo se ofrecen meses sin ningún pago y sin una decisión del usuario: los
  // cerrados, exonerados o con monto acordado no se tocan desde aquí.
  const months = periodsBetween(firstBillingPeriod(client.billingStartDate ?? client.createdAt, client.paymentDay), current)
    .filter((period) => {
      const key = periodKey(period);
      const exception = exceptionByPeriod.get(key);
      if (closed.has(key) || paid.has(key)) return false;
      if (!exception || exception.reason === RATE_FREEZE_REASON) return true;
      // La pausa que empezó este mismo mes se puede deshacer al reactivar.
      return wasDormant && isPauseRow(exception) && comparePeriods(period, current) === 0;
    })
    .map((period) => {
      const exception = exceptionByPeriod.get(periodKey(period));
      return {
        period: periodKey(period),
        label: periodLabel(period),
        amount: recurringCharge({
          monthlyRate: client.monthlyRate,
          exception: exception && isPauseRow(exception) ? null : exception,
        }),
        waive: willBeDormant
          ? comparePeriods(period, current) === 0
          : comparePeriods(period, current) < 0 && (!pausedFrom || comparePeriods(period, pausedFrom) >= 0),
      };
    });

  return { current, exceptions, exceptionByPeriod, closed, paid, pausedFrom, willBeDormant, months };
}

/** Meses sin pago sobre los que hay que decidir al cambiar el estado de un cliente. */
export async function getPauseBillingPlan(
  reader: Reader,
  clientId: string,
  nextStatus: string
): Promise<PauseBillingPlan> {
  const state = await loadBillingState(reader, clientId, nextStatus);
  if (!state) return { action: "NONE", months: [] };
  return { action: state.willBeDormant ? "PAUSE" : "RESUME", months: state.months };
}

/**
 * Aplica la pausa o la reactivación. Debe ejecutarse antes de cambiar el estado
 * y la tarifa, en la misma transacción.
 *
 * `waivedPeriods` son los meses que el usuario decidió no cobrar. Sin esa
 * decisión solo se exonera lo que cubre una pausa conocida: nunca se perdona
 * una deuda por suposición.
 */
export async function applyPauseBilling(
  tx: Prisma.TransactionClient,
  input: { clientId: string; nextStatus: string; waivedPeriods?: string[] }
): Promise<void> {
  const { clientId, nextStatus } = input;
  const state = await loadBillingState(tx, clientId, nextStatus);
  if (!state) return;
  const { current, exceptions, exceptionByPeriod, closed, paid, pausedFrom, willBeDormant, months } = state;

  const offered = new Map(months.map((month) => [month.period, month]));
  const waived = new Set(
    input.waivedPeriods ??
      months.filter((month) => month.waive && (willBeDormant || pausedFrom)).map((month) => month.period)
  );
  for (const period of waived) {
    if (!offered.has(period)) {
      const parsed = parsePeriod(period);
      throw new Error(`${parsed ? periodLabel(parsed) : "Un mes"} ya no está pendiente. Vuelve a intentarlo.`);
    }
  }

  const skip = async (period: Period) => {
    const { year, month } = period;
    const data = { type: "SKIP", overrideAmount: null, reason: PAUSE_REASON };
    await tx.clientBillingException.upsert({
      where: { clientId_year_month: { clientId, year, month } },
      create: { clientId, year, month, ...data },
      update: data,
    });
  };
  for (const period of waived) await skip(parsePeriod(period)!);

  if (willBeDormant) {
    // La marca de la pausa: el primer mes, desde el actual, que nadie decidió.
    // Si el mes en curso se exoneró, ya es esa marca.
    if (waived.has(periodKey(current))) return;
    let from = offered.has(periodKey(current)) || paid.has(periodKey(current)) ? shiftPeriod(current, 1) : current;
    while (exceptionByPeriod.has(periodKey(from)) || closed.has(periodKey(from))) from = shiftPeriod(from, 1);
    await skip(from);
    return;
  }

  // Al reactivar se retira la marca que ya no aplica: la de meses futuros y la
  // del mes en curso si se decidió cobrarlo.
  const obsolete = exceptions.filter(
    (row) =>
      isPauseRow(row) &&
      (comparePeriods(row, current) > 0 || (comparePeriods(row, current) === 0 && !waived.has(periodKey(row))))
  );
  if (obsolete.length > 0) {
    await tx.clientBillingException.deleteMany({ where: { id: { in: obsolete.map((row) => row.id) } } });
  }
}

/** Deja escritos los meses de una pausa en curso, para que un cambio de tarifa no los convierta en deuda. */
export async function writePausedPeriods(tx: Prisma.TransactionClient, clientId: string): Promise<void> {
  const client = await tx.client.findUniqueOrThrow({ where: { id: clientId }, select: { status: true } });
  if (!isDormantStatus(client.status)) return;
  const pausedFrom = (await getPauseStarts(tx, [clientId])).get(clientId);
  const [exceptions, closures] = await Promise.all([
    tx.clientBillingException.findMany({ where: { clientId }, select: { year: true, month: true } }),
    tx.clientMonthlyClosure.findMany({ where: { clientId }, select: { year: true, month: true } }),
  ]);
  const decided = new Set([...exceptions, ...closures].map(periodKey));
  await tx.clientBillingException.createMany({
    data: pausedPeriods({ pausedFrom, end: currentPeriod(), decided }).map(({ year, month }) => ({
      clientId,
      year,
      month,
      type: "SKIP",
      reason: PAUSE_REASON,
    })),
    skipDuplicates: true,
  });
}
