"use strict";

import { db } from "./db.ts";
import { createTransactionSchema, updateTransactionSchema } from "../schemas/finance.ts";
import { Prisma } from "@prisma/client";
import { getPauseStarts } from "./client-pause-service.ts";
import { getClientMonthlyClosureRows } from "./finance-monthly-close-service.ts";
import { accrualDate, paidAtChange, resolvePaidAt } from "./finance-payment-state.ts";
import {
  calendarDateBeforeWhere,
  calendarDaysBetween,
  calendarPeriod,
  comparePeriods,
  currentPeriod,
  daysInPeriod,
  ecuadorCalendarDate,
  instantPeriod,
  noonOfPeriodDay,
  parsePeriod,
  periodKey,
  periodLabel,
  periodRange,
  type Period,
} from "./finance-periods.ts";
import {
  firstBillingPeriod,
  isDormantStatus,
  pausedPeriods,
  periodsBetween,
  recurringBalance,
  recurringCharge,
  type RecurringClosure,
  type RecurringException,
} from "./finance-recurring.ts";
import type { Transaction } from "@prisma/client";
import type { ApiResponse } from "../types/index.ts";

async function revalidateFinancePaths(paths: string[]): Promise<void> {
  const { revalidatePath } = await import("next/cache");
  paths.forEach((path) => revalidatePath(path));
}

/** Fecha de devengo según el mes elegido en el formulario; por defecto, ahora. */
function resolveCreatedAt(periodMonth: string | undefined, now: Date): Date {
  if (!periodMonth) return now;
  const period = parsePeriod(periodMonth);
  if (!period) throw new Error("El período no es válido");
  return accrualDate(period, now);
}

/**
 * Crea una nueva transacción en la base de datos
 * Valida permisos: ADMIN puede crear INCOME/HONORARIOS, EDITOR solo EXPENSE
 */
export async function createTransactionInDb(
  input: unknown,
  userId: string,
  userRole: string
): Promise<ApiResponse<Transaction>> {
  try {
    const validatedData = createTransactionSchema.parse(input);

    // Si es HONORARIOS, solo ADMIN puede crearlo
    if (validatedData.type === "HONORARIOS" && userRole !== "ADMIN") {
      return {
        success: false,
        error: "No tienes permisos para crear transacciones de tipo HONORARIOS",
      };
    }

    // Si es EDITOR, solo puede crear gastos (EXPENSE) y se fuerza assignedToId
    if (userRole === "EDITOR") {
      if (validatedData.type !== "EXPENSE") {
        return {
          success: false,
          error: "Solo puedes crear transacciones de tipo EXPENSE",
        };
      }
      // Forzar assignedToId al userId del EDITOR
      validatedData.assignedToId = userId;
    }

    const now = new Date();

    // Crear la transacción
    const transaction = await db.transaction.create({
      data: {
        amount: validatedData.amount,
        type: validatedData.type,
        status: validatedData.status ?? "PENDING",
        description: validatedData.description ?? null,
        category: validatedData.category ?? null,
        relatedClientId: validatedData.relatedClientId ?? null,
        clientId: validatedData.clientId ?? null,
        assignedToId: validatedData.assignedToId ?? null,
        userId: validatedData.userId ?? null,
        paidAt: validatedData.status === "PAID" ? resolvePaidAt(validatedData.paidAt, now) : null,
        createdAt: resolveCreatedAt(validatedData.periodMonth, now),
      },
    });

    // Notificar a los admins sobre nuevos ingresos u honorarios
    if (transaction.type === "INCOME" || transaction.type === "HONORARIOS") {
      try {
        const { notifyAdminsWithPush } = await import("@/lib/system-notifications");

        const typeLabel = transaction.type === "INCOME" ? "Ingreso" : "Honorario";
        const description = transaction.description || "Sin descripción";

        await notifyAdminsWithPush(
          `Nuevo ${typeLabel.toLowerCase()} registrado`,
          `Se registró un ${typeLabel.toLowerCase()}: ${description} - $${transaction.amount}`,
          "ADMIN_ALERT",
          "/finance",
          userId
        );
      } catch (error) {
        console.error("❌ Error al enviar notificaciones a admins:", error);
      }
    }

    await revalidateFinancePaths(["/finance", "/"]);

    return { success: true, data: transaction };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al crear transacción",
    };
  }
}

/**
 * Actualiza una transacción existente
 */
export async function updateTransactionInDb(
  id: string,
  input: unknown
): Promise<ApiResponse<Transaction>> {
  try {
    const validatedData = updateTransactionSchema.parse(input);
    const requested = validatedData.paidAt ? resolvePaidAt(validatedData.paidAt) : undefined;

    // La fecha de cobro depende del estado anterior: se lee con la fila
    // bloqueada para que dos ediciones simultáneas no la pisen.
    const transaction = await db.$transaction(async (tx) => {
      const [current] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status" FROM "Transaction" WHERE "id" = ${id} FOR UPDATE
      `;
      if (!current) throw new Error("Transacción no encontrada");

      return tx.transaction.update({
        where: { id },
        data: {
          paidAt: paidAtChange({ currentStatus: current.status, nextStatus: validatedData.status, requested }),
          ...(validatedData.amount !== undefined && { amount: validatedData.amount }),
          ...(validatedData.type !== undefined && { type: validatedData.type }),
          ...(validatedData.status !== undefined && { status: validatedData.status }),
          ...(validatedData.description !== undefined && { description: validatedData.description }),
          ...(validatedData.relatedClientId !== undefined && {
            relatedClientId: validatedData.relatedClientId || null,
          }),
          ...(validatedData.assignedToId !== undefined && {
            assignedToId: validatedData.assignedToId || null,
          }),
        },
      });
    });

    await revalidateFinancePaths(["/", "/finance", "/finance/receivables"]);

    return { success: true, data: transaction };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al actualizar transacción",
    };
  }
}

/**
 * Obtiene una transacción por ID con relaciones
 */
export async function getTransactionByIdFromDb(
  transactionId: string
): Promise<Transaction & { user?: { id: string; name: string | null; image: string | null } | null }> {
  try {
    const transaction = await db.transaction.findUnique({
      where: { id: transactionId },
      include: {
        relatedClient: true,
        user: {
          select: { id: true, name: true, image: true },
        },
      },
    });

    if (!transaction) {
      throw new Error("Transacción no encontrada");
    }

    console.log("🗄️ Transaction from DB:", {
      id: transaction.id,
      amount: transaction.amount,
      type: transaction.type,
      userId: transaction.userId,
      status: transaction.status,
      description: transaction.description,
      userRelation: transaction.user,
    });

    return transaction;
  } catch (error) {
    throw error instanceof Error ? error : new Error("Error al obtener transacción");
  }
}

/**
 * Obtiene transacciones con opciones de filtrado
 */
export async function getTransactionsFromDb(options?: {
  type?: "INCOME" | "EXPENSE" | "HONORARIOS";
  status?: "PENDING" | "PAID" | "CANCELLED";
  assignedToId?: string;
  relatedClientId?: string;
  limit?: number;
  skip?: number;
}): Promise<ApiResponse<Transaction[]>> {
  try {
    const transactions = await db.transaction.findMany({
      where: {
        ...(options?.type && { type: options.type }),
        ...(options?.status && { status: options.status }),
        ...(options?.assignedToId && { assignedToId: options.assignedToId }),
        ...(options?.relatedClientId && { relatedClientId: options.relatedClientId }),
      },
      include: {
        relatedClient: true,
      },
      orderBy: {
        createdAt: "desc",
      },
      take: options?.limit,
      skip: options?.skip,
    });

    return { success: true, data: transactions };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al obtener transacciones",
    };
  }
}

/**
 * Marca una transacción pendiente como pagada y notifica si es honorario.
 *
 * El cambio de estado es una sola escritura condicionada: de varios clics
 * simultáneos solo uno la aplica y avisa. Los demás, y los reintentos,
 * devuelven el registro con su fecha de pago original.
 */
export async function markTransactionAsPaidInDb(
  transactionId: string,
  paidAt?: string
): Promise<ApiResponse<Transaction>> {
  try {
    const paymentDate = resolvePaidAt(paidAt);
    const { transaction, justPaid } = await db.$transaction(async (tx) => {
      const { count } = await tx.transaction.updateMany({
        where: { id: transactionId, status: "PENDING" },
        data: { status: "PAID", paidAt: paymentDate },
      });
      return {
        transaction: await tx.transaction.findUnique({ where: { id: transactionId } }),
        justPaid: count === 1,
      };
    });

    if (!transaction) {
      return { success: false, error: "Transacción no encontrada" };
    }
    if (transaction.status !== "PAID") {
      return { success: false, error: "Una transacción anulada no se puede marcar como pagada" };
    }

    if (justPaid) await revalidateFinancePaths(["/", "/finance", "/finance/receivables"]);

    // Notificar si es pago de honorarios
    if (justPaid && transaction.type === "HONORARIOS" && transaction.userId) {
      try {
        const { sendNotification } = await import("./system-notifications.ts");
        await sendNotification({
          userId: transaction.userId,
          message: `Se ha procesado el pago de tus honorarios por $${transaction.amount}.`,
          type: "PAYMENT",
          createdBy: undefined,
        });
      } catch (error) {
        console.error("❌ Error al enviar notificación de pago:", error);
      }
    }

    return { success: true, data: transaction };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al marcar transacción como pagada",
    };
  }
}

/**
 * Cambia el estado de varias transacciones a la vez con las mismas reglas de
 * fecha de cobro que la edición individual.
 */
export async function updateTransactionsStatusInDb(
  ids: string[],
  status: "PENDING" | "PAID" | "CANCELLED"
): Promise<number> {
  const now = new Date();
  // Solo las que cambian de estado: repetir la acción no mueve fechas.
  await db.transaction.updateMany({
    where: { id: { in: ids }, status: { not: status } },
    data: { status, paidAt: paidAtChange({ currentStatus: "", nextStatus: status, now }) },
  });
  return db.transaction.count({ where: { id: { in: ids }, status } });
}

/**
 * Cancela una transacción (marca como CANCELLED)
 */
export async function cancelTransactionInDb(
  transactionId: string
): Promise<ApiResponse<Transaction>> {
  return updateTransactionInDb(transactionId, { status: "CANCELLED" });
}

type BillingExceptionRow = {
  clientId: string;
  month: number;
  year: number;
  type: string;
  overrideAmount: number | null;
};

// Un fallo aquí debe llegar al usuario: seguir sin excepciones mostraría como
// deuda los meses exonerados o ya pagados.
async function getBillingExceptions(input: {
  clientIds: string[];
  maxYear: number;
  maxMonth: number;
}): Promise<BillingExceptionRow[]> {
  if (input.clientIds.length === 0) {
    return [];
  }

  return db.$queryRaw<Array<BillingExceptionRow>>`
    SELECT
      "clientId",
      "month",
      "year",
      "type",
      "overrideAmount"
    FROM "ClientBillingException"
    WHERE "clientId" IN (${Prisma.join(input.clientIds)})
      AND (
        "year" < ${input.maxYear}
        OR (
          "year" = ${input.maxYear}
          AND "month" <= ${input.maxMonth}
        )
      )
  `;
}

/** Mensualidades con saldo de un cliente, desde su primer cobro hasta `endPeriod`. */
function buildRecurringPeriods(input: {
  startPeriod: Period;
  endPeriod: Period;
  paymentDay: number;
  monthlyRate: number;
  today: Date;
  clientId: string;
  clientName: string;
  clientLogo?: string | null;
  exceptionsByPeriod: Map<string, RecurringException>;
  closuresByPeriod: Map<string, RecurringClosure>;
  paidAmountsByPeriod: Map<string, number>;
}): Array<{
  id: string;
  clientName: string;
  clientLogo?: string | null;
  description: string;
  amount: number;
  date: Date;
  daysOverdue: number;
  status: "PENDING";
  sourceType: "RECURRING";
}> {
  return periodsBetween(input.startPeriod, input.endPeriod).flatMap((period) => {
    const key = periodKey(period);
    const paidAmount = input.paidAmountsByPeriod.get(key) ?? 0;
    const charge = recurringCharge({
      monthlyRate: input.monthlyRate,
      exception: input.exceptionsByPeriod.get(key),
      closure: input.closuresByPeriod.get(key),
    });
    const remainingAmount = recurringBalance(charge, paidAmount);
    if (remainingAmount <= 0) return [];

    const dueDate = noonOfPeriodDay(period, input.paymentDay);
    return [{
      id: `recurring-${input.clientId}-${period.year}-${period.month}`,
      clientName: input.clientName,
      clientLogo: input.clientLogo ?? undefined,
      description: paidAmount > 0
        ? `Saldo pendiente ${periodLabel(period)} - ${input.clientName} (Abonó $${paidAmount.toFixed(2)})`
        : `Fee mensual ${periodLabel(period)} - ${input.clientName}`,
      amount: remainingAmount,
      date: dueDate,
      daysOverdue: calendarDaysBetween(dueDate, input.today),
      status: "PENDING" as const,
      sourceType: "RECURRING" as const,
    }];
  });
}

/**
 * Obtiene el resumen de cuentas por cobrar
 * Incluye facturas pendientes, transacciones INCOME y tarifas mensuales recurrentes
 */
export async function getReceivablesFromDb(
  userId: string,
  period: Period = currentPeriod()
): Promise<
  ApiResponse<{
    totalReceivable: number;
    clientsWithDebt: number;
    monthProjection: number;
    pendingTransactions: Array<{
      id: string;
      clientName?: string;
      clientLogo?: string | null;
      description: string;
      amount: number;
      date: Date;
      daysOverdue: number;
      status: "PENDING" | "PAID";
      sourceType: "INVOICE" | "TRANSACTION" | "RECURRING";
    }>;
  }>
> {
  try {
    // Un mes anterior se mide a su último día; el actual, a hoy.
    const today = comparePeriods(period, currentPeriod()) === 0
      ? ecuadorCalendarDate()
      : ecuadorCalendarDate(noonOfPeriodDay(period, daysInPeriod(period)));
    const { end: periodEnd } = periodRange(period);

    const allInvoicesPromise = db.invoice.findMany({
      where: calendarDateBeforeWhere("generatedAt", periodEnd),
      include: {
        client: true,
      },
      orderBy: {
        generatedAt: "asc",
      },
    });

    const allTransactionsPromise = db.transaction.findMany({
      where: {
        type: "INCOME",
        createdAt: { lt: periodEnd },
        OR: [
          { assignedToId: userId },
          { assignedToId: null },
        ],
      },
      include: {
        relatedClient: true,
      },
      orderBy: {
        createdAt: "asc",
      },
    });

    const recurringClientsPromise = db.client.findMany({
      where: {
        monthlyRate: { gt: 0 },
        paymentDay: { not: null },
        status: { not: "INACTIVE" },
      },
      select: {
        id: true,
        name: true,
        logo: true,
        status: true,
        monthlyRate: true,
        paymentDay: true,
        billingStartDate: true,
        createdAt: true,
      },
      orderBy: {
        name: "asc",
      },
    });

    const [allInvoices, allTransactions, recurringClients] = await Promise.all([
      allInvoicesPromise,
      allTransactionsPromise,
      recurringClientsPromise,
    ]);
    const recurringClientIdsArray = recurringClients.map((client) => client.id);

    const [billingExceptions, closureRows, pauseStarts] = await Promise.all([
      getBillingExceptions({
        clientIds: recurringClientIdsArray,
        maxYear: period.year,
        maxMonth: period.month,
      }),
      getClientMonthlyClosureRows(recurringClientIdsArray, {
        maxYear: period.year,
        maxMonth: period.month,
      }),
      getPauseStarts(db, recurringClients.filter((client) => isDormantStatus(client.status)).map((client) => client.id)),
    ]);

    // Mientras dura una pausa, sus meses cuentan como exonerados.
    const exceptionsByClient = new Map(
      recurringClientIdsArray.map((clientId) => {
        const own = billingExceptions.filter((exception) => exception.clientId === clientId);
        const closed = closureRows.filter((row) => row.clientId === clientId);
        const paused = pausedPeriods({
          pausedFrom: pauseStarts.get(clientId),
          end: period,
          decided: new Set([...own, ...closed].map(periodKey)),
        }).map((month) => ({ ...month, clientId, type: "SKIP", overrideAmount: null }));
        return [clientId, [...own, ...paused]] as const;
      })
    );
    const closuresByClient = new Map(
      recurringClientIdsArray.map((clientId) => [
        clientId,
        closureRows.filter((row) => row.clientId === clientId),
      ])
    );

    const recurringClientIds = new Set(recurringClients.map(c => c.id));

    const currentMonthInvoices = allInvoices.filter(
      (invoice) => comparePeriods(calendarPeriod(invoice.generatedAt), period) === 0
    );

    const currentMonthTransactions = allTransactions.filter(
      (transaction) => comparePeriods(instantPeriod(transaction.createdAt), period) === 0
    );

    const recurringTransactions = recurringClients.flatMap((client) => {
      const paymentDay = client.paymentDay ?? null;

      if (!paymentDay || client.monthlyRate <= 0) {
        return [];
      }
      const paidAmountsByPeriod = new Map<string, number>();
      const addPayment = (paidPeriod: Period, amount: number) => {
        const key = periodKey(paidPeriod);
        paidAmountsByPeriod.set(key, (paidAmountsByPeriod.get(key) ?? 0) + amount);
      };

      allInvoices
        .filter((invoice) => invoice.clientId === client.id && invoice.status === "PAID")
        .forEach((invoice) => addPayment(calendarPeriod(invoice.generatedAt), invoice.amount));

      allTransactions
        .filter((transaction) => {
          const relatedClientId = transaction.relatedClientId ?? transaction.clientId ?? null;
          return relatedClientId === client.id && transaction.status === "PAID";
        })
        .forEach((transaction) => addPayment(instantPeriod(transaction.createdAt), transaction.amount));

      return buildRecurringPeriods({
        startPeriod: firstBillingPeriod(client.billingStartDate ?? client.createdAt, paymentDay),
        endPeriod: period,
        paymentDay,
        monthlyRate: client.monthlyRate,
        today,
        clientId: client.id,
        clientName: client.name || "Cliente sin nombre",
        clientLogo: client.logo ?? undefined,
        exceptionsByPeriod: new Map((exceptionsByClient.get(client.id) ?? []).map((row) => [periodKey(row), row])),
        closuresByPeriod: new Map((closuresByClient.get(client.id) ?? []).map((row) => [periodKey(row), row])),
        paidAmountsByPeriod,
      });
    });

    const pendingInvoicesNonRecurring = allInvoices
      .filter(inv => {
        if (inv.clientId && recurringClientIds.has(inv.clientId)) return false;
        return inv.status === "PENDING" || inv.status === "OVERDUE";
      })
      .map(inv => {
        return {
          id: inv.id,
          clientName: inv.client?.name || "Cliente sin nombre",
          clientLogo: inv.client?.logo || undefined,
          description: `Factura - ${inv.client?.name || "Cliente"}`,
          amount: inv.amount,
          date: inv.generatedAt,
          daysOverdue: calendarDaysBetween(inv.generatedAt, today),
          status: "PENDING" as const,
          sourceType: "INVOICE" as const,
        };
      });

    const pendingTransactionsNonRecurring = allTransactions
      .filter(t => {
        const relatedClientId = t.relatedClientId ?? t.clientId ?? null;
        if (relatedClientId && recurringClientIds.has(relatedClientId)) return false;
        return t.status === "PENDING";
      })
      .map(t => {
        return {
          id: t.id,
          clientName: t.relatedClient?.name || "Sin cliente asignado",
          clientLogo: t.relatedClient?.logo || undefined,
          description: t.description || "Transacción",
          amount: t.amount,
          date: t.createdAt,
          daysOverdue: calendarDaysBetween(ecuadorCalendarDate(t.createdAt), today),
          status: "PENDING" as const,
          sourceType: "TRANSACTION" as const,
        };
      });

    const totalReceivable =
      pendingInvoicesNonRecurring.reduce((sum, inv) => sum + inv.amount, 0) +
      pendingTransactionsNonRecurring.reduce((sum, t) => sum + t.amount, 0) +
      recurringTransactions.reduce((sum, rt) => sum + rt.amount, 0);

    const clientsWithDebtSet = new Set<string>();
    pendingInvoicesNonRecurring.forEach(inv => {
      const originalInv = allInvoices.find(i => i.id === inv.id);
      if (originalInv?.clientId) clientsWithDebtSet.add(originalInv.clientId);
    });
    pendingTransactionsNonRecurring.forEach(t => {
      const originalT = allTransactions.find(tr => tr.id === t.id);
      const relatedClientId = originalT?.relatedClientId ?? originalT?.clientId ?? null;
      if (relatedClientId) clientsWithDebtSet.add(relatedClientId);
    });
    recurringTransactions.forEach(rt => {
      const clientId = rt.id.split("-").slice(1, -2).join("-");
      clientsWithDebtSet.add(clientId);
    });
    const clientsWithDebt = clientsWithDebtSet.size;

    const monthProjection =
      recurringClients.reduce((sum, client) => {
        const isThisPeriod = (row: Period) => comparePeriods(row, period) === 0;
        return sum + recurringCharge({
          monthlyRate: client.monthlyRate,
          exception: exceptionsByClient.get(client.id)?.find(isThisPeriod),
          closure: closuresByClient.get(client.id)?.find(isThisPeriod),
        });
      }, 0) +
      currentMonthInvoices
        .filter(inv => !inv.clientId || !recurringClientIds.has(inv.clientId))
        .reduce((sum, inv) => sum + inv.amount, 0) +
      currentMonthTransactions
        .filter(t => {
          const relatedClientId = t.relatedClientId ?? t.clientId ?? null;
          return !relatedClientId || !recurringClientIds.has(relatedClientId);
        })
        .reduce((sum, t) => sum + t.amount, 0);

    const pendingList = [
      ...pendingInvoicesNonRecurring,
      ...pendingTransactionsNonRecurring,
      ...recurringTransactions,
    ].sort((a, b) => a.date.getTime() - b.date.getTime());

    return {
      success: true,
      data: {
        totalReceivable,
        clientsWithDebt,
        monthProjection,
        pendingTransactions: pendingList,
      },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al obtener cuentas por cobrar",
    };
  }
}
