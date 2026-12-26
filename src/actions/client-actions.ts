"use server";

import { requireActor, requireAdmin, requireClientAccess, requireReportAccess } from "@/lib/server-access";
import { clientScope, taskScope, shootScope, operationalClient } from "@/lib/access-policy";
import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import {
  clientBillingExceptionSchema,
  createClientSchema,
  createCredentialSchema,
  credentialGroupSchema,
  deleteCredentialGroupSchema,
  updateClientSchema,
} from "@/schemas/client";
import {
  calendarDateWhere,
  currentPeriod,
  daysInPeriod,
  instantWhere,
  periodKey,
  periodRange,
  shiftPeriod,
} from "@/lib/finance-periods";
import { firstBillingPeriod, isDormantStatus, periodsBetween, RATE_FREEZE_REASON } from "@/lib/finance-recurring";
import {
  applyPauseBilling,
  getPauseBillingPlan,
  writePausedPeriods,
  type PauseBillingPlan,
} from "@/lib/client-pause-service";
import { lockFinanceKey } from "@/lib/finance-locks";
import type { ApiResponse } from "@/types";
import type { Prisma, Client, Credential, ContentTask, BrandAsset, TaskMetrics } from "@prisma/client";

type ClientBillingExceptionRecord = {
  id: string;
  clientId: string;
  month: number;
  year: number;
  type: "SKIP" | "OVERRIDE_AMOUNT" | "MARK_AS_PAID";
  overrideAmount: number | null;
  reason: string;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
};

async function listClientBillingExceptions(
  clientId: string
): Promise<ClientBillingExceptionRecord[]> {
  try {
    return await db.$queryRaw<Array<ClientBillingExceptionRecord>>`
      SELECT
        "id",
        "clientId",
        "month",
        "year",
        "type",
        "overrideAmount",
        "reason",
        "notes",
        "createdAt",
        "updatedAt"
      FROM "ClientBillingException"
      WHERE "clientId" = ${clientId}
      ORDER BY "year" DESC, "month" DESC, "updatedAt" DESC
    `;
  } catch {
    return [];
  }
}

/**
 * Antes de cambiar la tarifa, fija la anterior en las mensualidades que ya se
 * generaron con ella: todas las de meses pasados, pagadas o no, y la del mes en
 * curso si ya está pagada. Sin esto, subir la tarifa en enero encarecía también
 * la deuda de diciembre. No toca meses con cierre ni con excepción propia.
 */
async function freezeRecurringPeriodsBeforeRateChange(
  tx: Prisma.TransactionClient,
  input: {
    clientId: string;
    previousMonthlyRate: number;
    nextMonthlyRate: number;
  }
): Promise<void> {
  const { clientId, previousMonthlyRate, nextMonthlyRate } = input;
  if (previousMonthlyRate <= 0 || previousMonthlyRate === nextMonthlyRate) {
    return;
  }

  const current = currentPeriod();
  const range = periodRange(current);
  const client = await tx.client.findUniqueOrThrow({
    where: { id: clientId },
    select: { paymentDay: true, billingStartDate: true, createdAt: true },
  });
  if (!client.paymentDay) return;

  const [invoices, transactions, exceptions, closures] = await Promise.all([
    tx.invoice.findMany({
      where: { clientId, status: "PAID", ...calendarDateWhere("generatedAt", range) },
      select: { amount: true },
    }),
    tx.transaction.findMany({
      where: {
        type: "INCOME",
        status: "PAID",
        createdAt: instantWhere(range),
        OR: [{ relatedClientId: clientId }, { clientId }],
      },
      select: { amount: true },
    }),
    tx.clientBillingException.findMany({ where: { clientId }, select: { year: true, month: true } }),
    tx.clientMonthlyClosure.findMany({ where: { clientId }, select: { year: true, month: true } }),
  ]);

  const paidThisMonth = [...invoices, ...transactions].reduce((sum, row) => sum + row.amount, 0);
  const lastPeriod = paidThisMonth >= previousMonthlyRate ? current : shiftPeriod(current, -1);
  const decided = new Set([...exceptions, ...closures].map(periodKey));
  const periods = periodsBetween(
    firstBillingPeriod(client.billingStartDate ?? client.createdAt, client.paymentDay),
    lastPeriod
  ).filter((period) => !decided.has(periodKey(period)));

  await tx.clientBillingException.createMany({
    data: periods.map(({ year, month }) => ({
      clientId,
      year,
      month,
      type: "OVERRIDE_AMOUNT",
      overrideAmount: previousMonthlyRate,
      reason: RATE_FREEZE_REASON,
      notes: `Se preserva el fee previo de ${previousMonthlyRate} antes de cambiarlo a ${nextMonthlyRate}.`,
    })),
    skipDuplicates: true,
  });
}

export async function getClientBillingExceptions(
  clientId: string
): Promise<ApiResponse<ClientBillingExceptionRecord[]>> {
  try {
    await requireAdmin();
    const { auth } = await import("@/auth");
    const session = await auth();

    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const client = await db.client.findUnique({
      where: { id: clientId },
      select: { id: true },
    });

    if (!client) {
      return { success: false, error: "Cliente no encontrado" };
    }

    return {
      success: true,
      data: await listClientBillingExceptions(clientId),
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al obtener excepciones mensuales",
    };
  }
}

export async function upsertClientBillingException(
  input: unknown
): Promise<ApiResponse<{ id: string }>> {
  try {
    await requireAdmin();
    const { auth } = await import("@/auth");
    const session = await auth();

    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const validatedData = clientBillingExceptionSchema.parse(input);
    const [yearStr, monthStr] = validatedData.period.split("-");
    const year = Number(yearStr);
    const month = Number(monthStr);

    const client = await db.client.findUnique({
      where: { id: validatedData.clientId },
      select: { id: true },
    });

    if (!client) {
      return { success: false, error: "Cliente no encontrado" };
    }

    const overrideAmount =
      validatedData.type === "OVERRIDE_AMOUNT"
        ? validatedData.overrideAmount ?? null
        : null;
    const reason = validatedData.reason.trim();
    const notes = validatedData.notes?.trim() ? validatedData.notes.trim() : null;

    const rows = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "ClientBillingException" (
        "id",
        "clientId",
        "month",
        "year",
        "type",
        "overrideAmount",
        "reason",
        "notes",
        "createdAt",
        "updatedAt"
      )
      VALUES (
        ${randomUUID()},
        ${validatedData.clientId},
        ${month},
        ${year},
        ${validatedData.type},
        ${overrideAmount},
        ${reason},
        ${notes},
        NOW(),
        NOW()
      )
      ON CONFLICT ("clientId", "year", "month")
      DO UPDATE SET
        "type" = EXCLUDED."type",
        "overrideAmount" = EXCLUDED."overrideAmount",
        "reason" = EXCLUDED."reason",
        "notes" = EXCLUDED."notes",
        "updatedAt" = NOW()
      RETURNING "id"
    `;

    revalidatePath(`/clients/${validatedData.clientId}`);
    revalidatePath("/finance");
    revalidatePath("/finance/receivables");
    revalidatePath("/finance/monthly-summary");
    revalidatePath("/finance/monthly-close");

    return {
      success: true,
      data: {
        id:
          rows[0]?.id ??
          `${validatedData.clientId}-${year}-${String(month).padStart(2, "0")}`,
      },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al guardar la excepción mensual",
    };
  }
}

export async function deleteClientBillingException(
  exceptionId: string
): Promise<ApiResponse<void>> {
  try {
    await requireAdmin();
    const { auth } = await import("@/auth");
    const session = await auth();

    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const rows = await db.$queryRaw<Array<{ clientId: string }>>`
      DELETE FROM "ClientBillingException"
      WHERE "id" = ${exceptionId}
      RETURNING "clientId"
    `;

    const clientId = rows[0]?.clientId;

    if (!clientId) {
      return { success: false, error: "Excepción no encontrada" };
    }

    revalidatePath(`/clients/${clientId}`);
    revalidatePath("/finance");
    revalidatePath("/finance/receivables");
    revalidatePath("/finance/monthly-summary");
    revalidatePath("/finance/monthly-close");

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al eliminar la excepción mensual",
    };
  }
}

/**
 * Server Action para crear un cliente
 * Valida con Zod, guarda en Prisma y revalida la ruta
 */
export async function createClient(
  input: unknown
): Promise<ApiResponse<Client>> {
  try {
    await requireAdmin();
    // 0. Verificar autenticación
    const { auth } = await import("@/auth");
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }

    // 1. Validar con Zod
    const validatedData = createClientSchema.parse(input);

    // 2. Operación de DB
    const client = await db.client.create({
      data: {
        name: validatedData.name,
        status: validatedData.status,
        color: validatedData.color || "#000000",
        contactEmails:
          validatedData.contactEmails && validatedData.contactEmails.length > 0
            ? JSON.stringify(validatedData.contactEmails)
            : null,
        // Los campos JSON se guardan como String en SQLite
        brandKit: validatedData.brandKit
          ? JSON.stringify(validatedData.brandKit)
          : null,
        vault: validatedData.vault
          ? JSON.stringify(validatedData.vault)
          : null,
        planConfig: validatedData.planConfig
          ? JSON.stringify(validatedData.planConfig)
          : null,
        monthlyReels: validatedData.monthlyReels ?? 0,
        monthlyFlyers: validatedData.monthlyFlyers ?? 0,
        monthlyShoots: validatedData.monthlyShoots ?? 0,
        monthlyRate: validatedData.monthlyRate ?? 0,
        paymentDay: validatedData.paymentDay ?? null,
        billingStartDate: validatedData.billingStartDate ?? null,
        lastPostDate: validatedData.lastPostDate ?? null,
        editorId: validatedData.editorId ?? null,
        communityId: validatedData.communityId ?? null,
        logo: validatedData.logo ?? null,
      },
    });

    // 3. Revalidar la ruta de clientes
    revalidatePath("/clients");

    // 4. Retornar éxito
    return { success: true, data: client };
  } catch (error) {
    // 5. Manejar errores
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al crear cliente",
    };
  }
}

/** Meses sin pago por decidir si el cliente pasa a `nextStatus`. Solo lee. */
export async function getClientPauseBillingPlan(
  clientId: string,
  nextStatus: string
): Promise<ApiResponse<PauseBillingPlan>> {
  try {
    await requireAdmin();
    return { success: true, data: await getPauseBillingPlan(db, clientId, nextStatus) };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al revisar los meses sin pago",
    };
  }
}

/**
 * Server Action para actualizar un cliente
 * Valida con Zod, actualiza en Prisma y revalida la ruta
 */
export async function updateClient(
  id: string,
  input: unknown
): Promise<ApiResponse<Client>> {
  try {
    await requireAdmin();
    // 0. Verificar autenticación
    const { auth } = await import("@/auth");
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }

    // 1. Validar con Zod
    const validatedData = updateClientSchema.parse(input);

    const existingClient = await db.client.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        monthlyRate: true,
      },
    });

    if (!existingClient) {
      return { success: false, error: "Cliente no encontrado" };
    }

    // 2. Operación de DB
    const client = await db.$transaction(async (tx) => {
      // Primero la pausa: los meses que exonera ya no se congelan con la tarifa anterior.
      if (validatedData.status !== undefined) {
        await lockFinanceKey(tx, `client-status:${id}`);
        await applyPauseBilling(tx, {
          clientId: id,
          nextStatus: validatedData.status,
          waivedPeriods: validatedData.waivedPeriods,
        });
      }

      if (
        validatedData.monthlyRate !== undefined &&
        validatedData.monthlyRate !== existingClient.monthlyRate
      ) {
        // Solo si sigue en pausa: al reactivarlo, el mes en curso ya se decidió arriba.
        if (isDormantStatus(validatedData.status ?? existingClient.status)) await writePausedPeriods(tx, id);
        await freezeRecurringPeriodsBeforeRateChange(tx, {
          clientId: id,
          previousMonthlyRate: existingClient.monthlyRate,
          nextMonthlyRate: validatedData.monthlyRate,
        });
      }

      return tx.client.update({
        where: { id },
        data: {
          ...(validatedData.name !== undefined && { name: validatedData.name }),
          ...(validatedData.status !== undefined && { status: validatedData.status }),
          ...(validatedData.color !== undefined && { color: validatedData.color }),
          ...(validatedData.contactEmails !== undefined && {
            contactEmails:
              validatedData.contactEmails && validatedData.contactEmails.length > 0
                ? JSON.stringify(validatedData.contactEmails)
                : null,
          }),
          ...(validatedData.brandKit !== undefined && {
            brandKit: validatedData.brandKit
              ? JSON.stringify(validatedData.brandKit)
              : null,
          }),
          ...(validatedData.vault !== undefined && {
            vault: validatedData.vault
              ? JSON.stringify(validatedData.vault)
              : null,
          }),
          ...(validatedData.logo !== undefined && { logo: validatedData.logo }),
          ...(validatedData.monthlyReels !== undefined && {
            monthlyReels: validatedData.monthlyReels,
          }),
          ...(validatedData.monthlyFlyers !== undefined && {
            monthlyFlyers: validatedData.monthlyFlyers,
          }),
          ...(validatedData.monthlyShoots !== undefined && {
            monthlyShoots: validatedData.monthlyShoots,
          }),
          ...(validatedData.monthlyRate !== undefined && {
            monthlyRate: validatedData.monthlyRate,
          }),
          ...(validatedData.paymentDay !== undefined && {
            paymentDay: validatedData.paymentDay,
          }),
          ...(validatedData.billingStartDate !== undefined && {
            billingStartDate: validatedData.billingStartDate ?? null,
          }),
          ...(validatedData.lastPostDate !== undefined && {
            lastPostDate: validatedData.lastPostDate ?? null,
          }),
          ...(validatedData.editorId !== undefined && {
            editorId: validatedData.editorId ?? null,
          }),
          ...(validatedData.communityId !== undefined && {
            communityId: validatedData.communityId ?? null,
          }),
        },
      });
    });

    // 3. Revalidar las rutas
    revalidatePath("/clients");
    revalidatePath(`/clients/${id}`);
    if (
      validatedData.monthlyRate !== undefined ||
      validatedData.paymentDay !== undefined ||
      validatedData.billingStartDate !== undefined ||
      validatedData.status !== undefined
    ) {
      revalidatePath("/finance");
      revalidatePath("/finance/receivables");
      revalidatePath("/finance/monthly-summary");
      revalidatePath("/finance/monthly-close");
    }
    // Si se actualizó editorId o communityId, revalidar /content para que las asignaciones automáticas funcionen
    if (validatedData.editorId !== undefined || validatedData.communityId !== undefined) {
      revalidatePath("/content");
    }

    // 4. Retornar éxito
    return { success: true, data: client };
  } catch (error) {
    // 5. Manejar errores
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al actualizar cliente",
    };
  }
}

/**
 * Server Action para obtener la rentabilidad de un cliente
 * Calcula ingresos pagados - gastos vinculados
 */
export async function getClientProfitability(
  clientId: string
): Promise<ApiResponse<{ income: number; expenses: number; profitability: number }>> {
  try {
    await requireAdmin();
    // Obtener ingresos pagados del cliente (facturas y transacciones)
    const paidInvoices = await db.invoice.findMany({
      where: {
        clientId,
        status: "PAID",
      },
    });

    const paidIncomeTransactions = await db.transaction.findMany({
      where: {
        relatedClientId: clientId,
        type: "INCOME",
        status: "PAID",
      },
    });

    const totalIncome = 
      paidInvoices.reduce((sum, inv) => sum + inv.amount, 0) +
      paidIncomeTransactions.reduce((sum, t) => sum + t.amount, 0);

    // Obtener gastos vinculados al cliente
    const clientExpenses = await db.expense.findMany({
      where: {
        clientId,
      },
    });

    const clientExpenseTransactions = await db.transaction.findMany({
      where: {
        relatedClientId: clientId,
        type: "EXPENSE",
      },
    });

    const totalExpenses = 
      clientExpenses.reduce((sum, exp) => sum + exp.amount, 0) +
      clientExpenseTransactions.reduce((sum, t) => sum + t.amount, 0);

    const profitability = totalIncome - totalExpenses;

    return {
      success: true,
      data: {
        income: totalIncome,
        expenses: totalExpenses,
        profitability,
      },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al calcular rentabilidad",
    };
  }
}

const clientOptionSelect = {
  id: true,
  name: true,
  logo: true,
  color: true,
  status: true,
  monthlyRate: true,
  monthlyReels: true,
  monthlyFlyers: true,
  editorId: true,
  communityId: true,
  brandDNA: true,
} satisfies Prisma.ClientSelect;

export type ClientOption = Prisma.ClientGetPayload<{ select: typeof clientOptionSelect }>;

/**
 * Lista ligera de clientes para selectores, filtros y tableros: solo sus datos
 * básicos, sin leer tareas, rodajes ni comentarios. Para métricas, getClients().
 */
export async function getClientOptions(): Promise<ApiResponse<ClientOption[]>> {
  try {
    const actor = await requireActor("clients.read");
    const clients = await db.client.findMany({
      where: clientScope(actor),
      select: clientOptionSelect,
      orderBy: { createdAt: "desc" },
    });

    return {
      success: true,
      // La tarifa y la deuda son datos comerciales: solo para administradores.
      data: actor.role === "ADMIN" ? clients : clients.map((client) => ({
        ...client,
        monthlyRate: 0,
        status: client.status === "DEBT" ? "ACTIVE" : client.status,
      })),
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al obtener clientes",
    };
  }
}

/**
 * Server Action para obtener todos los clientes con sus métricas del mes
 * Retorna los clientes ordenados por fecha de creación descendente
 */
export async function getClients(): Promise<ApiResponse<Array<
  Omit<Client, "tasks" | "shootings"> & {
    hasPendingFeedback: boolean;
    reelsCompleted: number;
    flyersCompleted: number;
    publishedTasksCount: number;
    pendingTasksCount: number;
    nextShootDate: Date | null;
    lastPostDate: Date | null;
    lastPostTask?: { title: string; postCopy?: string };
    nextShootDetails?: { title: string; address?: string };
  }
>>> {
  try {
    const actor = await requireActor("clients.read");
    const now = new Date();
    const { start: currentMonthStart, end: currentMonthEnd } = periodRange(currentPeriod(now));

    const clients = await db.client.findMany({
      where: clientScope(actor),
      include: {
        tasks: {
          where: taskScope(actor),
          select: {
            type: true,
            status: true,
            publishedAt: true,
            title: true,
            postCopy: true,
            dueDate: true,
          },
        },
        shootings: {
          select: {
            startTime: true,
            status: true,
            title: true,
            address: true,
          },
          where: {
            ...shootScope(actor),
            status: "SCHEDULED",
            startTime: {
              gte: now,
            },
          },
          orderBy: {
            startTime: "asc",
          },
          take: 1,
        },
      },
      orderBy: { createdAt: "desc" },
    });

    // Obtener todos los clientIds para verificar feedbacks pendientes
    const clientIds = clients.map((c) => c.id);
    let pendingFeedbacksMap = new Map<string, boolean>();

    try {
      const pendingFeedbacks = await db.clientFeedback.findMany({
        where: {
          clientId: { in: clientIds },
          viewed: false,
        },
        select: {
          clientId: true,
        },
        distinct: ["clientId"],
      });

      pendingFeedbacks.forEach((feedback) => {
        pendingFeedbacksMap.set(feedback.clientId, true);
      });
    } catch (feedbackError) {
      // Si la tabla no existe aún, simplemente ignorar el error
      console.warn("No se pudo verificar feedbacks pendientes:", feedbackError);
    }

    // Estados válidos para contar como "completado" (APPROVED, CLIENT_APPROVED o PUBLISHED)
    // Nota: SCHEDULED no es un estado de ContentTask, solo de Shoot
    const validCompletionStates = ['APPROVED', 'CLIENT_APPROVED', 'PUBLISHED'];

    const clientsWithMetrics = clients.map((client) => {
      // Filtrar tareas del mes actual (basado en publishedAt o dueDate)
      const tasksThisMonth = client.tasks.filter((task) => {
        const taskDate = task.publishedAt || task.dueDate;
        if (!taskDate) return false;
        const date = new Date(taskDate);
        return date >= currentMonthStart && date < currentMonthEnd;
      });

      // 1. Último posteo: fecha más reciente de tareas PUBLISHED (de cualquier fecha)
      const publishedTasks = client.tasks.filter(
        (task) => task.status === "PUBLISHED" && task.publishedAt
      );
      const lastPostDate = publishedTasks.length > 0
        ? publishedTasks
            .sort((a, b) => new Date(b.publishedAt!).getTime() - new Date(a.publishedAt!).getTime())[0]
            .publishedAt
        : null;

      // Detalles de la última tarea publicada para tooltip
      const lastPostTask = publishedTasks.length > 0
        ? publishedTasks.sort((a, b) =>
            new Date(b.publishedAt!).getTime() - new Date(a.publishedAt!).getTime()
          )[0]
        : undefined;

      // 2. Reels completados (mes actual): tareas en estados válidos del mes actual
      const reelsCompleted = tasksThisMonth.filter(
        (task) => task.type === "REEL" && validCompletionStates.includes(task.status)
      ).length;

      // 3. Flyers completados (mes actual): tareas en estados válidos del mes actual
      const flyersCompleted = tasksThisMonth.filter(
        (task) => task.type === "FLYER" && validCompletionStates.includes(task.status)
      ).length;

      // 4. Tareas publicadas (mes actual): solo estado PUBLISHED del mes actual
      const publishedTasksCount = tasksThisMonth.filter(
        (task) => task.status === "PUBLISHED"
      ).length;

      // 5. Tareas pendientes (todas): excluir finalizadas o no publicables
      const pendingTasksCount = client.tasks.filter(
        (task) => !["PUBLISHED", "CANCELLED", "REJECTED", "PAUSED"].includes(task.status)
      ).length;

      // Próximo rodaje
      const nextShootDate = client.shootings.length > 0
        ? client.shootings[0].startTime
        : null;

      // Detalles del próximo rodaje para tooltip
      const nextShootDetails = client.shootings.length > 0
        ? {
            title: client.shootings[0].title,
            address: client.shootings[0].address,
          }
        : undefined;

      const hasPendingFeedback = pendingFeedbacksMap.has(client.id);
      const { tasks, shootings, ...clientWithoutRelations } = client;

      return {
        ...(actor.role === "ADMIN" ? { ...clientWithoutRelations, pageAccessToken: null } : operationalClient(clientWithoutRelations)),
        hasPendingFeedback,
        reelsCompleted,
        flyersCompleted,
        publishedTasksCount,
        pendingTasksCount,
        nextShootDate,
        lastPostDate,
        lastPostTask: lastPostTask ? {
          title: lastPostTask.title,
          postCopy: lastPostTask.postCopy,
        } : undefined,
        nextShootDetails,
      };
    });

    return { success: true, data: clientsWithMetrics as any };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al obtener clientes",
    };
  }
}

// Tipo para Client con relaciones incluidas
export type ClientWithRelations = Client & {
  tasks: (ContentTask & { metrics: TaskMetrics | null })[];
  credentials: Credential[];
  brandAssets: BrandAsset[];
};

/**
 * Server Action para obtener un cliente por ID
 * Incluye todas sus tareas y credenciales
 */
export async function getClientById(
  id: string
): Promise<ApiResponse<ClientWithRelations & { hasPendingFeedback: boolean }>> {
  try {
    const actor = await requireClientAccess(id);
    const client = await db.client.findFirst({
      where: { AND: [{ id }, clientScope(actor)] },
      include: {
        tasks: {
          where: taskScope(actor),
          include: {
            metrics: true,
          },
          orderBy: { createdAt: "desc" },
        },
        credentials: actor.role === "ADMIN" ? {
          orderBy: { createdAt: "desc" as const },
        } : false,
        brandAssets: {
          orderBy: { createdAt: "desc" },
        },
        editor: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
        community: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
    });

    if (!client) {
      return {
        success: false,
        error: "Cliente no encontrado",
      };
    }

    // Intentar obtener feedbacks pendientes de forma segura
    let hasPendingFeedback = false;
    try {
      const feedbacks = await db.clientFeedback.findMany({
        where: {
          clientId: id,
          viewed: false,
        },
        take: 1,
      });
      hasPendingFeedback = feedbacks.length > 0;
    } catch (feedbackError) {
      // Si la tabla no existe aún, simplemente ignorar el error
      // Esto permite que la página funcione mientras se migra la base de datos
      console.warn("No se pudo verificar feedbacks pendientes:", feedbackError);
    }

    return {
      success: true,
      data: {
        ...(actor.role === "ADMIN" ? { ...client, pageAccessToken: null } : {
          ...operationalClient(client), tasks: client.tasks.map((task) => ({ ...task, reviewToken: null })), brandAssets: client.brandAssets,
          editor: null, community: null,
        }),
        hasPendingFeedback,
      } as ClientWithRelations & { hasPendingFeedback: boolean },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al obtener cliente",
    };
  }
}

export interface ClientReportData {
  client: {
    id: string;
    name: string;
    monthlyReels: number;
    monthlyFlyers: number;
    monthlyRate: number;
  };
  deliverables: {
    reelsCompleted: number;
    flyersCompleted: number;
    reelsContracted: number;
    flyersContracted: number;
    completedTasks: Array<{
      id: string;
      title: string;
      type: string;
      publishedAt: Date | null;
    }>;
  };
  financial: {
    currentMonthInvoice: {
      amount: number;
      status: string;
      dueDate: Date | null;
    } | null;
    linkedExpenses: Array<{
      id: string;
      description: string;
      amount: number;
      category: string;
      date: Date;
    }>;
  };
  weeklyEffort: Array<{
    week: string;
    weekNumber: number;
    tasksCount: number;
  }>;
  month: string;
  year: number;
}

/**
 * Server Action para obtener datos del reporte mensual del cliente
 */
export async function getClientReportData(
  clientId: string,
  month?: number,
  year?: number,
  shareToken?: string
): Promise<ApiResponse<ClientReportData>> {
  try {
    await requireReportAccess(clientId, shareToken);
    const client = await db.client.findUnique({
      where: { id: clientId },
      select: { id: true, name: true, monthlyReels: true, monthlyFlyers: true, monthlyRate: true },
    });
    if (!client) return { success: false, error: "Cliente no encontrado" };

    // Determinar mes y año (por defecto mes actual)
    const current = currentPeriod();
    const reportMonth = month ?? current.month - 1;
    const reportYear = year ?? current.year;
    const reportPeriod = { year: reportYear, month: reportMonth + 1 };
    const range = periodRange(reportPeriod);

    // Obtener tareas del mes (completadas y publicadas)
    const tasks = await db.contentTask.findMany({
      where: {
        clientId,
        publishedAt: instantWhere(range),
      },
      orderBy: {
        publishedAt: "desc",
      },
    });

    // Contar entregables completados
    const reelsCompleted = tasks.filter((t) => t.type === "REEL").length;
    const flyersCompleted = tasks.filter((t) => t.type === "FLYER").length;

    // Obtener factura del mes actual
    const invoice = await db.invoice.findFirst({
      where: {
        clientId,
        ...calendarDateWhere("generatedAt", range),
      },
      orderBy: {
        generatedAt: "desc",
      },
    });

    // Obtener gastos vinculados al cliente del mes (solo PENDING - no reembolsados)
    const expenses = await db.expense.findMany({
      where: {
        clientId,
        ...calendarDateWhere("date", range),
        reimbursed: false, // Solo gastos pendientes de reembolso
      },
      orderBy: {
        date: "desc",
      },
    });

    // Obtener transacciones de tipo EXPENSE pendientes vinculadas al cliente
    const expenseTransactions = await db.transaction.findMany({
      where: {
        type: "EXPENSE",
        status: "PENDING", // Solo gastos pendientes
        relatedClientId: clientId,
        createdAt: instantWhere(range),
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    // Calcular esfuerzo semanal
    const weeklyEffort: Array<{ week: string; weekNumber: number; tasksCount: number }> = [];
    const weeksInMonth = Math.ceil(daysInPeriod(reportPeriod) / 7);
    const weekMs = 7 * 24 * 60 * 60 * 1000;

    for (let week = 0; week < weeksInMonth; week++) {
      const weekStart = range.start.getTime() + week * weekMs;
      const weekTasks = tasks.filter((task) => {
        const publishedAt = task.publishedAt?.getTime();
        return publishedAt !== undefined && publishedAt >= weekStart && publishedAt < weekStart + weekMs;
      });

      const weekNumber = week + 1;
      weeklyEffort.push({
        week: `Semana ${weekNumber}`,
        weekNumber,
        tasksCount: weekTasks.length,
      });
    }

    // Nombres de meses en español
    const monthNames = [
      "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
      "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"
    ];

    return {
      success: true,
      data: {
        client: {
          id: client.id,
          name: client.name,
          monthlyReels: client.monthlyReels,
          monthlyFlyers: client.monthlyFlyers,
          monthlyRate: client.monthlyRate,
        },
        deliverables: {
          reelsCompleted,
          flyersCompleted,
          reelsContracted: client.monthlyReels,
          flyersContracted: client.monthlyFlyers,
          completedTasks: tasks.map((t) => ({
            id: t.id,
            title: t.title,
            type: t.type,
            publishedAt: t.publishedAt,
          })),
        },
        financial: {
          currentMonthInvoice: invoice
            ? {
                amount: invoice.amount,
                status: invoice.status,
                dueDate: invoice.dueDate,
              }
            : null,
          linkedExpenses: [
            ...expenses.map((e) => ({
              id: e.id,
              description: e.description,
              amount: e.amount,
              category: e.category,
              date: e.date,
            })),
            ...expenseTransactions.map((t) => ({
              id: t.id,
              description: t.description || "Gasto",
              amount: t.amount,
              category: t.category || "OTROS",
              date: t.createdAt,
            })),
          ],
        },
        weeklyEffort,
        month: monthNames[reportMonth],
        year: reportYear,
      },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al obtener datos del reporte",
    };
  }
}

/**
 * Server Action para generar un token de enlace compartido para el cliente
 */
export async function generateShareToken(
  clientId: string
): Promise<ApiResponse<{ shareToken: string; shareUrl: string }>> {
  try {
    await requireAdmin();
    // Generar UUID único
    const shareToken = randomUUID();

    // Actualizar el cliente con el token
    const client = await db.client.update({
      where: { id: clientId },
      data: { shareToken },
    });

    // Construir la URL compartida
    const shareUrl = `${process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"}/reports/share/${shareToken}`;

    return {
      success: true,
      data: {
        shareToken: client.shareToken!,
        shareUrl,
      },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al generar enlace compartido",
    };
  }
}

/**
 * Server Action para obtener un cliente por su shareToken
 */
export async function getClientByShareToken(
  shareToken: string
): Promise<ApiResponse<Pick<Client, "id" | "name" | "logo" | "color">>> {
  try {
    if (typeof shareToken !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(shareToken)) {
      return { success: false, error: "Enlace no válido" };
    }
    const client = await db.client.findUnique({
      where: { shareToken }, select: { id: true, name: true, logo: true, color: true },
    });

    if (!client) {
      return {
        success: false,
        error: "Enlace no válido o expirado",
      };
    }

    return { success: true, data: client };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al obtener cliente",
    };
  }
}

/**
 * Server Action para agregar una credencial
 * Valida con Zod, guarda en Prisma y revalida la ruta
 */
export async function addCredential(
  input: unknown
): Promise<ApiResponse<Credential>> {
  try {
    await requireAdmin();
    // 0. Verificar autenticación
    const { auth } = await import("@/auth");
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }

    // 1. Validar con Zod
    const validatedData = createCredentialSchema.parse(input);

    // 2. Operación de DB
    const credential = await db.credential.create({
      data: {
        service: validatedData.service,
        username: validatedData.username,
        password: validatedData.password,
        url: validatedData.url || null,
        clientId: validatedData.clientId,
      },
    });

    // 3. Revalidar la ruta del cliente
    revalidatePath(`/clients/${validatedData.clientId}`);

    // 4. Retornar éxito
    return { success: true, data: credential };
  } catch (error) {
    // 5. Manejar errores
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al crear credencial",
    };
  }
}

/**
 * Server Action para guardar un grupo de credenciales
 * Reemplaza las credenciales existentes del grupo cuando aplica
 */
export async function saveCredentialGroup(
  input: unknown
): Promise<ApiResponse<Credential[]>> {
  try {
    await requireAdmin();
    const { auth } = await import("@/auth");
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }

    const validatedData = credentialGroupSchema.parse(input);
    const existingCredentialIds = validatedData.existingCredentials.map((credential) => credential.id);

    const credentials = await db.$transaction(async (tx) => {
      if (existingCredentialIds.length > 0) {
        await tx.credential.deleteMany({
          where: {
            clientId: validatedData.clientId,
            id: { in: existingCredentialIds },
          },
        });
      }

      return Promise.all(
        validatedData.services.map((service) =>
          tx.credential.create({
            data: {
              service,
              username: validatedData.username,
              password: validatedData.password,
              url: validatedData.url || null,
              clientId: validatedData.clientId,
            },
          })
        )
      );
    });

    revalidatePath(`/clients/${validatedData.clientId}`);

    return { success: true, data: credentials };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al guardar grupo de credenciales",
    };
  }
}

/**
 * Server Action para eliminar un grupo de credenciales
 */
export async function deleteCredentialGroup(
  input: unknown
): Promise<ApiResponse<void>> {
  try {
    await requireAdmin();
    const { auth } = await import("@/auth");
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }

    const validatedData = deleteCredentialGroupSchema.parse(input);

    await db.credential.deleteMany({
      where: {
        clientId: validatedData.clientId,
        id: { in: validatedData.credentialIds },
      },
    });

    revalidatePath(`/clients/${validatedData.clientId}`);

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al eliminar grupo de credenciales",
    };
  }
}

/**
 * Server Action para eliminar una credencial
 */
export async function deleteCredential(
  id: string
): Promise<ApiResponse<void>> {
  try {
    await requireAdmin();
    // Obtener la credencial para saber el clientId antes de borrarla
    const credential = await db.credential.findUnique({
      where: { id },
      select: { clientId: true },
    });

    if (!credential) {
      return {
        success: false,
        error: "Credencial no encontrada",
      };
    }

    // Eliminar la credencial
    await db.credential.delete({
      where: { id },
    });

    // Revalidar la ruta del cliente
    revalidatePath(`/clients/${credential.clientId}`);

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al eliminar credencial",
    };
  }
}

/**
 * Server Action para agregar un Brand Asset
 * Guarda la información del archivo subido en UploadThing
 */
export async function addBrandAsset(
  input: {
    name: string;
    url: string;
    fileKey: string;
    fileType: string;
    clientId: string;
    fileSize?: number;
  }
): Promise<ApiResponse<BrandAsset>> {
  try {
    await requireAdmin();
    const asset = await db.brandAsset.create({
      data: {
        name: input.name,
        url: input.url,
        fileKey: input.fileKey,
        fileType: input.fileType,
        fileSize: input.fileSize,
        clientId: input.clientId,
      } as any,
    });

    revalidatePath(`/clients/${input.clientId}`);

    return { success: true, data: asset };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al agregar asset",
    };
  }
}

/**
 * Server Action para obtener el cumplimiento del contrato mensual
 * Retorna los conteos de tareas publicadas por tipo
 */
export async function getContractFulfillment(
  clientId: string
): Promise<ApiResponse<{ publishedReels: number; publishedFlyers: number }>> {
  try {
    await requireClientAccess(clientId);
    const { countPublishedTasksByType } = await import("@/lib/finance-logic");
    
    const [publishedReels, publishedFlyers] = await Promise.all([
      countPublishedTasksByType(clientId, "REEL"),
      countPublishedTasksByType(clientId, "FLYER"),
    ]);

    return {
      success: true,
      data: { publishedReels, publishedFlyers },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al obtener cumplimiento del contrato",
    };
  }
}

/**
 * Server Action para eliminar un Brand Asset
 * También elimina el archivo de UploadThing usando UTApi
 */
export async function deleteBrandAsset(
  id: string
): Promise<ApiResponse<void>> {
  try {
    await requireAdmin();
    // Obtener el asset para saber el clientId y fileKey
    const asset = await db.brandAsset.findUnique({
      where: { id },
      select: { clientId: true, fileKey: true },
    });

    if (!asset) {
      return {
        success: false,
        error: "Asset no encontrado",
      };
    }

    // Eliminar el archivo de UploadThing usando UTApi
    try {
      const { UTApi } = await import("uploadthing/server");
      const utapi = new UTApi();
      await utapi.deleteFiles(asset.fileKey);
    } catch (error) {
      console.error("Error al eliminar archivo de UploadThing:", error);
      // Continuar con la eliminación de la BD aunque falle UploadThing
    }

    // Eliminar el asset de la BD
    await db.brandAsset.delete({
      where: { id },
    });

    revalidatePath(`/clients/${asset.clientId}`);

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al eliminar asset",
    };
  }
}

/**
 * Server Action para actualizar la configuración de métricas de un cliente
 * @param clientId - ID del cliente
 * @param enabledMetrics - Array con los nombres de las métricas habilitadas
 */
export async function updateClientMetricsConfig(
  clientId: string,
  enabledMetrics: string[]
): Promise<ApiResponse<Client>> {
  try {
    await requireAdmin();
    // Validar que el cliente existe
    const existingClient = await db.client.findUnique({
      where: { id: clientId },
    });

    if (!existingClient) {
      return {
        success: false,
        error: "Cliente no encontrado",
      };
    }

    // Crear el objeto de configuración
    const metricsConfig = JSON.stringify({ enabledMetrics });

    // Actualizar el cliente
    const updatedClient = await db.client.update({
      where: { id: clientId },
      data: {
        metricsConfig,
      },
    });

    // Revalidar la ruta del cliente
    revalidatePath(`/clients/${clientId}`);

    return { success: true, data: updatedClient };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al actualizar configuración de métricas",
    };
  }
}

/**
 * Server Action para eliminar un cliente y toda su información relacionada
 */
export async function deleteClient(
  clientId: string
): Promise<ApiResponse<void>> {
  try {
    await requireAdmin();
    // 0. Verificar autenticación y permisos
    const { auth } = await import("@/auth");
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }
    if (session.user.role !== "ADMIN") {
      return { success: false, error: "Solo los administradores pueden eliminar clientes" };
    }

    const client = await db.client.findUnique({
      where: { id: clientId },
      select: { id: true, name: true },
    });

    if (!client) {
      return { success: false, error: "Cliente no encontrado" };
    }

    const [clientTasks, clientAssets] = await Promise.all([
      db.contentTask.findMany({
        where: { clientId },
        select: { id: true },
      }),
      db.brandAsset.findMany({
        where: { clientId },
        select: { fileKey: true },
      }),
    ]);

    if (clientAssets.length > 0) {
      try {
        const { UTApi } = await import("uploadthing/server");
        const utapi = new UTApi();
        await utapi.deleteFiles(clientAssets.map((asset) => asset.fileKey));
      } catch (error) {
        console.error("Error al eliminar assets del cliente:", error);
      }
    }

    const taskIds = clientTasks.map((task) => task.id);
    const timeEntryWhere = taskIds.length
      ? { OR: [{ clientId }, { taskId: { in: taskIds } }] }
      : { clientId };

    await db.$transaction([
      db.timeEntry.deleteMany({
        where: timeEntryWhere,
      }),
      db.transaction.deleteMany({
        where: {
          OR: [{ relatedClientId: clientId }, { clientId }],
        },
      }),
      db.expense.deleteMany({
        where: { clientId },
      }),
      db.client.delete({
        where: { id: clientId },
      }),
    ]);

    revalidatePath("/clients");
    revalidatePath("/content");
    revalidatePath("/finance");
    revalidatePath("/finance/receivables");
    revalidatePath("/");

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al eliminar cliente",
    };
  }
}


