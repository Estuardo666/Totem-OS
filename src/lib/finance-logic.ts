// Internal server service. Public mutations must go through authorized actions.

import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { lockFinanceKey } from "@/lib/finance-locks";
import { getClientMonthlyClosureRows } from "@/lib/finance-monthly-close-service";
import {
  calendarDateWhere,
  comparePeriods,
  currentPeriod,
  daysInPeriod,
  instantWhere,
  noonOfPeriodDay,
  periodKey,
  periodRange,
  type PeriodRange,
} from "@/lib/finance-periods";
import { firstBillingPeriod, recurringCharge } from "@/lib/finance-recurring";
import { sendNotification } from "@/lib/system-notifications";

type MonthlyBillingExceptionRow = {
  clientId: string;
  type: string;
  overrideAmount: number | null;
};

async function getCurrentMonthBillingExceptions(clientIds: string[], year: number, month: number): Promise<MonthlyBillingExceptionRow[]> {
  if (clientIds.length === 0) {
    return [];
  }

  // Si esta lectura falla, el proceso debe detenerse: seguir sin excepciones
  // generaría cobros a clientes exonerados.
  return db.$queryRaw<Array<MonthlyBillingExceptionRow>>`
    SELECT
      "clientId",
      "type",
      "overrideAmount"
    FROM "ClientBillingException"
    WHERE "clientId" IN (${Prisma.join(clientIds)})
      AND "year" = ${year}
      AND "month" = ${month}
  `;
}

/**
 * Cuenta las tareas completadas (PUBLISHED) de un tipo específico para un cliente en el mes actual
 * Filtra estrictamente por mes y año actual usando publishedAt
 */
export async function countPublishedTasksByType(
  clientId: string,
  type: "REEL" | "FLYER"
): Promise<number> {
  const count = await db.contentTask.count({
    where: {
      clientId,
      type,
      status: "PUBLISHED",
      publishedAt: instantWhere(periodRange(currentPeriod())),
    },
  });

  return count;
}

async function hasPlanCompletionNotificationInMonth(input: {
  userId: string;
  clientName: string;
  type: string;
  range: PeriodRange;
}): Promise<boolean> {
  const notification = await db.notification.findFirst({
    where: {
      userId: input.userId,
      type: input.type,
      clientName: input.clientName,
      message: {
        contains: "completó su plan mensual",
      },
      createdAt: instantWhere(input.range),
    },
    select: {
      id: true,
    },
  });

  return Boolean(notification);
}

export async function createMonthlyPaymentTransactions(): Promise<{
  created: number;
  skipped: number;
  errors: Array<{ clientId: string; error: string }>;
}> {
  const period = currentPeriod();
  const range = periodRange(period);

  const clients = await db.client.findMany({
    where: {
      paymentDay: { not: null },
    },
    select: {
      id: true,
      name: true,
      status: true,
      monthlyRate: true,
      paymentDay: true,
      billingStartDate: true,
      createdAt: true,
    },
  });

  const clientIds = clients.map((client) => client.id);
  const billingExceptions = await getCurrentMonthBillingExceptions(
    clientIds,
    period.year,
    period.month
  );
  const closureRows = await getClientMonthlyClosureRows(clientIds, {
    maxYear: period.year,
    maxMonth: period.month,
  });

  const exceptionByClient = new Map(
    billingExceptions.map((exception: MonthlyBillingExceptionRow) => [exception.clientId, exception])
  );
  const closureByClient = new Map(
    closureRows
      .filter((row) => comparePeriods(row, period) === 0)
      .map((row) => [row.clientId, row])
  );

  let created = 0;
  let skipped = 0;
  const errors: Array<{ clientId: string; error: string }> = [];

  for (const client of clients) {
    try {
      const paymentDay = client.paymentDay ?? null;
      if (!paymentDay || client.monthlyRate <= 0) {
        skipped++;
        continue;
      }

      if (comparePeriods(firstBillingPeriod(client.billingStartDate ?? client.createdAt, paymentDay), period) > 0) {
        skipped++;
        continue;
      }

      if (client.status === "PAUSED") {
        skipped++;
        continue;
      }

      const amountToCharge = recurringCharge({
        monthlyRate: client.monthlyRate,
        exception: exceptionByClient.get(client.id),
        closure: closureByClient.get(client.id),
      });

      if (amountToCharge <= 0) {
        skipped++;
        continue;
      }

      const scheduledDay = Math.min(paymentDay, daysInPeriod(period));

      // Un solo cobro por cliente y mes aunque el proceso corra dos veces a la vez.
      const wasCreated = await db.$transaction(async (tx) => {
        await lockFinanceKey(tx, `scheduled-payment:${client.id}:${periodKey(period)}`);
        const existing = await tx.transaction.findFirst({
          where: {
            relatedClientId: client.id,
            type: "INCOME",
            description: { contains: "Cobro mensual programado" },
            // Los programados antiguos guardaron el día de pago a medianoche UTC.
            ...calendarDateWhere("createdAt", range),
          },
          select: { id: true },
        });
        if (existing) return false;

        await tx.transaction.create({
          data: {
            amount: amountToCharge,
            type: "INCOME",
            status: "PENDING",
            description: `Cobro mensual programado - ${client.name} (día ${scheduledDay})`,
            relatedClientId: client.id,
            clientId: client.id,
            createdAt: noonOfPeriodDay(period, scheduledDay),
          },
        });
        return true;
      });

      if (!wasCreated) {
        skipped++;
        continue;
      }

      created++;
    } catch (error) {
      errors.push({
        clientId: client.id,
        error: error instanceof Error ? error.message : "Error desconocido",
      });
    }
  }

  return { created, skipped, errors };
}

/**
 * Verifica si el cliente ha cumplido con su plan mensual y crea una transacción automática si es necesario
 * Retorna true si se creó una transacción, false en caso contrario
 */
export async function checkAndCreateAutomaticTransaction(
  clientId: string
): Promise<{ created: boolean; transactionId?: string; error?: string }> {
  try {
    const client = await db.client.findUnique({
      where: { id: clientId },
      select: {
        id: true,
        name: true,
        monthlyReels: true,
        monthlyFlyers: true,
        monthlyRate: true,
        editorId: true,
        logo: true,
      },
    });

    if (!client) {
      return { created: false, error: "Cliente no encontrado" };
    }

    if (client.monthlyReels === 0 && client.monthlyFlyers === 0) {
      return { created: false };
    }

    if (client.monthlyRate === 0) {
      return { created: false };
    }

    const publishedReels = await countPublishedTasksByType(clientId, "REEL");
    const publishedFlyers = await countPublishedTasksByType(clientId, "FLYER");
    const range = periodRange(currentPeriod());
    const reelsFulfilled = client.monthlyReels > 0 && publishedReels >= client.monthlyReels;
    const flyersFulfilled = client.monthlyFlyers > 0 && publishedFlyers >= client.monthlyFlyers;
    let shouldCreateTransaction = false;

    if (client.monthlyReels > 0 && client.monthlyFlyers > 0) {
      shouldCreateTransaction = reelsFulfilled && flyersFulfilled;
    } else if (client.monthlyReels > 0) {
      shouldCreateTransaction = reelsFulfilled;
    } else if (client.monthlyFlyers > 0) {
      shouldCreateTransaction = flyersFulfilled;
    }

    if (!shouldCreateTransaction) {
      return { created: false };
    }

    try {
      const admins = await db.user.findMany({
        where: { roleCode: "ADMIN" },
        select: { id: true },
      });

      for (const admin of admins) {
        const alreadyNotified = await hasPlanCompletionNotificationInMonth({
          userId: admin.id,
          clientName: client.name,
          type: "ADMIN_ALERT",
          range,
        });

        if (alreadyNotified) {
          continue;
        }

        await sendNotification({
          userId: admin.id,
          message: `El cliente ${client.name} completó su plan mensual (${publishedReels}/${client.monthlyReels} Reels, ${publishedFlyers}/${client.monthlyFlyers} Flyers). Revisa la cobranza manual del fee por $${client.monthlyRate}.`,
          type: "ADMIN_ALERT",
          createdBy: undefined,
          clientLogo: client.logo ?? undefined,
          clientName: client.name,
        });
      }
    } catch (error) {
      console.error("❌ Error al enviar notificaciones de cobro automático:", error);
    }

    try {
      if (client.editorId) {
        const alreadyNotified = await hasPlanCompletionNotificationInMonth({
          userId: client.editorId,
          clientName: client.name,
          type: "INFO",
          range,
        });

        if (!alreadyNotified) {
          await sendNotification({
            userId: client.editorId,
            message: `¡Meta cumplida! El cliente ${client.name} completó su plan mensual (${publishedReels}/${client.monthlyReels} Reels, ${publishedFlyers}/${client.monthlyFlyers} Flyers). Se enviará solo un aviso para revisión de cobranza manual.`,
            type: "INFO",
            createdBy: undefined,
            clientLogo: client.logo ?? undefined,
            clientName: client.name,
          });
        }
      }
    } catch (error) {
      console.error("❌ Error al enviar notificación al Account Manager:", error);
    }

    return { created: false };
  } catch (error) {
    console.error("❌ Error al verificar cumplimiento de contrato:", error);
    return {
      created: false,
      error: error instanceof Error ? error.message : "Error desconocido",
    };
  }
}

