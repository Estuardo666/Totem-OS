// Internal server service. Public mutations must go through authorized actions.

import { auth } from "@/auth";
import { db } from "@/lib/db";
import { requirePastOrCurrentPeriod } from "@/lib/finance-payment-state";
import { calendarDateWhere, periodRange } from "@/lib/finance-periods";
import { periodCashWhere } from "@/lib/finance-treasury-logic";
import type { ApiResponse } from "@/types";
import type {
  CreateProfitDistributionInput,
  ProfitDistributionWithItems,
} from "@/schemas/profit-distribution";
import {
  calcProfit,
  getMonthName,
} from "@/lib/finance-funds-logic";
import { getFinanceSettingsWithFallback } from "@/actions/finance-settings-actions";
import { getEmergencyFundBalance } from "@/lib/finance-emergency-fund-service";
import { calculateProfitShares } from "@/lib/finance-distribution-invariants";

// ---------------------------------------------------------------------------
// Get profit calculation preview for a given month
// ---------------------------------------------------------------------------

export async function getProfitPreview(
  year: number,
  month: number
): Promise<
  ApiResponse<{
    collectedCash: number;
    totalExpensesPaid: number;
    totalHonorariosPaid: number;
    netProfit: number;
    fundContribution: number;
    distributableAmount: number;
    canDistribute: boolean;
    reasonNoDistribution?: string;
    eligibleUsers: Array<{
      userId: string;
      userName: string;
      profitSharePercent: number;
    }>;
    existingDistribution: { id: string; status: string } | null;
  }>
> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const range = periodRange({ year, month });
    const cash = periodCashWhere(range);

    // Caja del mes por fecha real de cobro/pago (paidAt). Un pago atrasado
    // registrado en su mes devengado se cobró después: contarlo en su devengo
    // lo sumaba aquí y también en la caja del mes en que llegó al banco.
    const [paidInvoices, paidIncomeTx, paidExpenseTx, paidHonorariosTx] =
      await Promise.all([
        db.invoice.findMany({
          where: { status: "PAID", ...cash.invoices },
          select: { amount: true },
        }),
        db.transaction.findMany({
          where: {
            type: "INCOME",
            status: "PAID",
            ...cash.transactions,
          },
          select: { amount: true },
        }),
        db.transaction.findMany({
          where: {
            type: "EXPENSE",
            status: "PAID",
            ...cash.transactions,
          },
          select: { amount: true },
        }),
        db.transaction.findMany({
          where: {
            type: "HONORARIOS",
            status: "PAID",
            ...cash.transactions,
          },
          select: { amount: true },
        }),
      ]);

    // Los gastos viven en dos sitios: transacciones de tipo EXPENSE y la tabla
    // de gastos (Uber, comida, suscripciones...). Contar solo las primeras
    // dejaba fuera casi todo el gasto real y sobrestimaba la utilidad.
    // Va fuera del Promise.all a proposito: una quinta consulta de Prisma ahi
    // dispara una inferencia de tipos que agota la memoria de TypeScript.
    const periodExpenses = await db.expense.findMany({
      where: calendarDateWhere("date", range),
      select: { amount: true },
    });

    const collectedCash =
      paidInvoices.reduce((s, i) => s + i.amount, 0) +
      paidIncomeTx.reduce((s, t) => s + t.amount, 0);

    const totalExpensesPaid =
      paidExpenseTx.reduce((s, t) => s + t.amount, 0) +
      periodExpenses.reduce((s, e) => s + e.amount, 0);
    const totalHonorariosPaid = paidHonorariosTx.reduce(
      (s, t) => s + t.amount,
      0
    );

    // Emergency fund state
    const fundBalanceResult = await getEmergencyFundBalance();
    const fundBalance = fundBalanceResult.success
      ? fundBalanceResult.data?.balance ?? 0
      : 0;

    const settings = await getFinanceSettingsWithFallback();
    const ef = settings.emergencyFund;

    const result = calcProfit({
      collectedCash,
      totalExpensesPaid,
      totalHonorariosPaid,
      emergencyFundEnabled: ef.enabled,
      emergencyFundContributionPct: ef.monthlyContributionPct,
      emergencyFundCurrentBalance: fundBalance,
      emergencyFundMinBalance: ef.minBalance,
      reserveBeforeDistribution: settings.reserveBeforeDistribution,
      profitDistributionEnabled: settings.profitDistributionEnabled,
    });

    // Eligible users (profitSharePercent > 0, emergencyFundEligible)
    const eligibleUsers = await db.user.findMany({
      where: {
        profitSharePercent: { gt: 0 },
        emergencyFundEligible: true,
      },
      select: { id: true, name: true, profitSharePercent: true },
    });

    // Check if distribution already exists for this month
    const existing = await db.profitDistribution.findUnique({
      where: { year_month: { year, month } },
      select: { id: true, status: true },
    });

    return {
      success: true,
      data: {
        collectedCash,
        totalExpensesPaid,
        totalHonorariosPaid,
        ...result,
        fundContribution: result.fundContribution,
        eligibleUsers: eligibleUsers.map((u) => ({
          userId: u.id,
          userName: u.name,
          profitSharePercent: u.profitSharePercent ?? 0,
        })),
        existingDistribution: existing,
      },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al calcular vista previa de utilidades",
    };
  }
}

// ---------------------------------------------------------------------------
// List distributions
// ---------------------------------------------------------------------------

export async function getProfitDistributions(
  filters?: { year?: number; status?: string }
): Promise<ApiResponse<ProfitDistributionWithItems[]>> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const where: Record<string, unknown> = {};
    if (filters?.year) where.year = filters.year;
    if (filters?.status) where.status = filters.status;

    const distributions = await db.profitDistribution.findMany({
      where,
      include: {
        items: {
          include: {
            user: {
              select: { id: true, name: true, image: true, profitSharePercent: true },
            },
          },
        },
      },
      orderBy: [{ year: "desc" }, { month: "desc" }],
    });

    return { success: true, data: distributions as ProfitDistributionWithItems[] };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al obtener distribuciones de utilidades",
    };
  }
}

// ---------------------------------------------------------------------------
// Get single distribution by ID
// ---------------------------------------------------------------------------

export async function getProfitDistributionById(
  id: string
): Promise<ApiResponse<ProfitDistributionWithItems>> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const distribution = await db.profitDistribution.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                image: true,
                profitSharePercent: true,
              },
            },
          },
        },
      },
    });

    if (!distribution) {
      return { success: false, error: "Distribución no encontrada" };
    }

    return {
      success: true,
      data: distribution as ProfitDistributionWithItems,
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al obtener distribución",
    };
  }
}

// ---------------------------------------------------------------------------
// Create draft distribution
// ---------------------------------------------------------------------------

export async function createDraftDistribution(
  input: CreateProfitDistributionInput
): Promise<ApiResponse<{ id: string }>> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    // Un mes que no ha empezado no tiene utilidad que congelar.
    requirePastOrCurrentPeriod({ year: input.year, month: input.month });

    // Prevent duplicate
    const existing = await db.profitDistribution.findUnique({
      where: { year_month: { year: input.year, month: input.month } },
    });
    if (existing) {
      return {
        success: false,
        error: `Ya existe una distribución para ${getMonthName(input.month)} ${input.year}`,
      };
    }

    // El navegador solo elige periodo y notas. La utilidad, el fondo, los
    // participantes, los porcentajes y los montos se reconstruyen desde la BD.
    const previewResult = await getProfitPreview(input.year, input.month);
    if (!previewResult.success || !previewResult.data) {
      return {
        success: false,
        error: previewResult.error ?? "No se pudo calcular la distribucion",
      };
    }
    if (!previewResult.data.canDistribute) {
      return {
        success: false,
        error: previewResult.data.reasonNoDistribution ?? "La distribucion no esta habilitada",
      };
    }

    const calculatedItems = calculateProfitShares(
      previewResult.data.distributableAmount,
      previewResult.data.eligibleUsers.map((user) => ({
        userId: user.userId,
        percent: user.profitSharePercent,
      }))
    );

    const distribution = await db.profitDistribution.create({
      data: {
        year: input.year,
        month: input.month,
        status: "DRAFT",
        totalProfit: previewResult.data.netProfit,
        fundContribution: previewResult.data.fundContribution,
        distributableAmount: previewResult.data.distributableAmount,
        notes: input.notes,
        items: {
          create: calculatedItems.map((item) => ({
            userId: item.userId,
            percent: item.percent,
            amount: item.amount,
          })),
        },
      },
    });

    return { success: true, data: { id: distribution.id } };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al crear distribución de utilidades",
    };
  }
}

/** Explica por qué una distribución no admitió el cambio pedido. */
async function rejectedTransition(
  id: string,
  action: "aprobar" | "pagar" | "eliminar"
): Promise<{ success: false; error: string }> {
  const distribution = await db.profitDistribution.findUnique({ where: { id }, select: { status: true } });
  if (!distribution) return { success: false, error: "Distribución no encontrada" };
  return {
    success: false,
    error:
      action === "eliminar"
        ? "Solo se pueden eliminar distribuciones en estado borrador"
        : `No se puede ${action} una distribución en estado ${distribution.status}`,
  };
}

// ---------------------------------------------------------------------------
// Approve distribution (DRAFT → APPROVED)
// ---------------------------------------------------------------------------

export async function approveDistribution(
  id: string
): Promise<ApiResponse<{ id: string }>> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    // El cambio de estado es la propia condición: dos clics no aprueban dos veces.
    const { count } = await db.profitDistribution.updateMany({
      where: { id, status: "DRAFT" },
      data: {
        status: "APPROVED",
        approvedById: session.user.id,
        approvedAt: new Date(),
      },
    });
    if (count === 0) return rejectedTransition(id, "aprobar");

    return { success: true, data: { id } };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al aprobar distribución",
    };
  }
}

// ---------------------------------------------------------------------------
// Pay distribution (APPROVED → PAID, creates Transaction HONORARIOS per item)
// ---------------------------------------------------------------------------

export async function payDistribution(
  id: string
): Promise<ApiResponse<{ id: string; transactionsCreated: number }>> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const now = new Date();

    // Primero se toma la distribución (APPROVED → PAID) y después se crean los
    // pagos, todo en una transacción. Un segundo clic espera, ya no la encuentra
    // aprobada y no paga; si algo falla, no queda ni el estado ni los pagos.
    const transactionsCreated = await db.$transaction(async (tx) => {
      const { count } = await tx.profitDistribution.updateMany({
        where: { id, status: "APPROVED" },
        data: { status: "PAID", paidAt: now },
      });
      if (count === 0) return null;

      const distribution = await tx.profitDistribution.findUniqueOrThrow({
        where: { id },
        include: { items: true },
      });

      // Los montos son los aprobados: pagar en enero no recalcula diciembre.
      for (const item of distribution.items) {
        const payout = await tx.transaction.create({
          data: {
            amount: item.amount,
            type: "HONORARIOS",
            status: "PAID",
            description: `Utilidad ${getMonthName(distribution.month)} ${distribution.year}`,
            userId: item.userId,
            createdAt: now,
            paidAt: now,
          },
        });

        await tx.profitDistributionItem.update({
          where: { id: item.id },
          data: { paidTransactionId: payout.id },
        });
      }

      return distribution.items.length;
    });
    if (transactionsCreated === null) return rejectedTransition(id, "pagar");

    return { success: true, data: { id, transactionsCreated } };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al pagar distribución",
    };
  }
}

// ---------------------------------------------------------------------------
// Delete distribution (only DRAFT)
// ---------------------------------------------------------------------------

export async function deleteProfitDistribution(
  id: string
): Promise<ApiResponse<void>> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    // La condición va en el borrado: si alguien la aprueba a la vez, no se pierde.
    const { count } = await db.profitDistribution.deleteMany({ where: { id, status: "DRAFT" } });
    if (count === 0) return rejectedTransition(id, "eliminar");

    return { success: true, data: undefined };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al eliminar distribución",
    };
  }
}
