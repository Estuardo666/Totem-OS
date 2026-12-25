/**
 * Finance Invoice Service
 * Gestiónde facturas (CRUD)
 */

import { db } from "@/lib/db";
import type { Invoice } from "@prisma/client";
import type { InvoiceStatus } from "@/types";
import { lockFinanceKey } from "@/lib/finance-locks";
import { paidAtChange } from "@/lib/finance-payment-state";
import { calendarDateWhere, instantWhere, noonOfPeriodDay, periodLabel, periodRange, type Period } from "@/lib/finance-periods";
import { recurringBalance, recurringCharge } from "@/lib/finance-recurring";

export interface CreateInvoiceInput {
  amount: number;
  status: InvoiceStatus;
  clientId: string;
  dueDate?: Date;
  generatedAt?: Date;
  paidAt?: Date;
}

/**
 * Crea una nueva factura
 */
export async function createInvoiceInDb(
  data: CreateInvoiceInput
): Promise<Invoice> {
  return db.invoice.create({
    data: {
      amount: data.amount,
      status: data.status,
      clientId: data.clientId,
      dueDate: data.dueDate ?? null,
      generatedAt: data.generatedAt ?? new Date(),
      paidAt: data.paidAt ?? (data.status === "PAID" ? new Date() : null),
    },
  });
}

/**
 * Crea una factura pagada (registra pago)
 */
export async function registerPaymentInDb(input: {
  amount: number;
  clientId: string;
  description?: string;
}): Promise<Invoice> {
  const now = new Date();
  return db.invoice.create({
    data: {
      amount: input.amount,
      status: "PAID",
      clientId: input.clientId,
      generatedAt: now,
      paidAt: now,
    },
    include: {
      client: true,
    },
  }) as Promise<Invoice>;
}

/**
 * Obtiene una factura por ID
 */
export async function getInvoiceByIdFromDb(id: string): Promise<Invoice | null> {
  return db.invoice.findUnique({
    where: { id },
    include: {
      client: true,
    },
  });
}

/**
 * Marca una factura como pagada. Si ya lo estaba conserva su fecha de cobro:
 * repetir el clic o reintentar la cola offline no mueve el dinero de mes.
 */
export async function markInvoiceAsPaidInDb(
  invoiceId: string,
  paidAt: Date = new Date()
): Promise<Invoice> {
  return db.$transaction(async (tx) => {
    await tx.invoice.updateMany({
      where: { id: invoiceId, status: { not: "PAID" } },
      data: { status: "PAID", paidAt },
    });
    const invoice = await tx.invoice.findUnique({ where: { id: invoiceId }, include: { client: true } });
    if (!invoice) throw new Error("Factura no encontrada");
    return invoice;
  });
}

/**
 * Registra el cobro de una mensualidad recurrente: una factura pagada con
 * devengo en su mes y, si la salda, la excepción que la saca de Por Cobrar.
 *
 * Todo ocurre en una transacción y con la mensualidad bloqueada, así que dos
 * clics simultáneos no generan dos cobros ni queda uno a medias.
 */
export async function registerRecurringPaymentInDb(input: {
  clientId: string;
  period: Period;
  amount: number;
  paidAt: Date;
  settlesPeriod: boolean;
}): Promise<void> {
  const { clientId, period, amount, paidAt, settlesPeriod } = input;
  const { year, month } = period;

  await db.$transaction(async (tx) => {
    await lockFinanceKey(tx, `recurring:${clientId}:${year}-${month}`);

    const range = periodRange(period);
    const client = await tx.client.findUnique({
      where: { id: clientId },
      select: { monthlyRate: true, paymentDay: true },
    });
    if (!client) throw new Error("Cliente no encontrado");

    const periodId = { clientId_year_month: { clientId, year, month } };
    const [exception, closure, invoices, transactions] = await Promise.all([
      tx.clientBillingException.findUnique({ where: periodId }),
      tx.clientMonthlyClosure.findUnique({ where: periodId }),
      tx.invoice.findMany({
        where: { clientId, status: "PAID", ...calendarDateWhere("generatedAt", range) },
        select: { amount: true, paidAt: true },
      }),
      tx.transaction.findMany({
        where: {
          type: "INCOME",
          status: "PAID",
          createdAt: instantWhere(range),
          OR: [{ relatedClientId: clientId }, { relatedClientId: null, clientId }],
        },
        select: { amount: true },
      }),
    ]);

    const paid = [...invoices, ...transactions].reduce((sum, row) => sum + row.amount, 0);
    if (recurringBalance(recurringCharge({ monthlyRate: client.monthlyRate, exception, closure }), paid) <= 0) {
      // El mismo cobro otra vez (doble clic, reintento de la cola): ya está hecho.
      const isRepeat = invoices.some(
        (invoice) =>
          invoice.amount === amount &&
          invoice.paidAt !== null &&
          Math.abs(invoice.paidAt.getTime() - paidAt.getTime()) < 24 * 60 * 60 * 1000
      );
      if (isRepeat) return;
      throw new Error(`La mensualidad de ${periodLabel(period)} ya no tiene saldo pendiente`);
    }

    await tx.invoice.create({
      data: {
        amount,
        status: "PAID",
        clientId,
        generatedAt: noonOfPeriodDay(period, client.paymentDay ?? 1),
        paidAt,
      },
    });

    // Abono parcial: el saldo restante sigue apareciendo en Por Cobrar.
    if (!settlesPeriod) return;

    const settled = { type: "MARK_AS_PAID", reason: "Marcado como pagado desde Por Cobrar" };
    await tx.clientBillingException.upsert({
      where: periodId,
      create: { clientId, year, month, ...settled },
      update: settled,
    });
  });
}

/**
 * Actualiza una factura
 */
export async function updateInvoiceInDb(
  id: string,
  data: {
    amount?: number;
    status?: InvoiceStatus;
    clientId?: string;
    dueDate?: Date | null;
    generatedAt?: Date;
    paidAt?: Date;
  }
): Promise<Invoice> {
  // Solo los campos editables: cualquier otra clave del payload (como `id`)
  // nunca llega a Prisma. `undefined` deja el valor actual intacto.
  const { amount, status, clientId, dueDate, generatedAt, paidAt: requested } = data;

  return db.$transaction(async (tx) => {
    const [current] = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT "status" FROM "Invoice" WHERE "id" = ${id} FOR UPDATE
    `;
    if (!current) throw new Error("Factura no encontrada");

    const paidAt = paidAtChange({ currentStatus: current.status, nextStatus: status, requested });
    return tx.invoice.update({
      where: { id },
      data: { amount, status, clientId, dueDate, generatedAt, paidAt },
    });
  });
}

/**
 * Obtiene facturas filtradas
 */
export async function getInvoicesFromDb(options?: {
  clientId?: string;
  status?: InvoiceStatus;
  startDate?: Date;
  endDate?: Date;
}): Promise<Invoice[]> {
  return db.invoice.findMany({
    where: {
      ...(options?.clientId && { clientId: options.clientId }),
      ...(options?.status && { status: options.status }),
      ...(options?.startDate && options?.endDate && {
        generatedAt: {
          gte: options.startDate,
          lte: options.endDate,
        },
      }),
    },
    include: {
      client: true,
    },
    orderBy: {
      generatedAt: "desc",
    },
  });
}

/**
 * Obtiene suma de facturas
 */
export async function getInvoicesSumFromDb(options?: {
  status?: InvoiceStatus;
  startDate?: Date;
  endDate?: Date;
}): Promise<number> {
  const invoices = await getInvoicesFromDb(options);
  return invoices.reduce((sum, invoice) => sum + invoice.amount, 0);
}

/**
 * Obtiene facturas pendientes (PENDING + OVERDUE)
 */
export async function getPendingInvoicesFromDb(
  clientId?: string
): Promise<Invoice[]> {
  return db.invoice.findMany({
    where: {
      status: { in: ["PENDING", "OVERDUE"] },
      ...(clientId && { clientId }),
    },
    include: {
      client: true,
    },
    orderBy: {
      dueDate: "asc",
    },
  });
}

/**
 * Obtiene suma de facturas pendientes
 */
export async function getPendingInvoicesSumFromDb(
  clientId?: string
): Promise<number> {
  const invoices = await getPendingInvoicesFromDb(clientId);
  return invoices.reduce((sum, invoice) => sum + invoice.amount, 0);
}

/**
 * Elimina una factura
 */
export async function deleteInvoiceFromDb(id: string): Promise<void> {
  await db.invoice.delete({ where: { id } });
}
