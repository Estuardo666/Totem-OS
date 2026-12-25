// Internal server service. Public mutations must go through authorized actions.

import { auth } from "@/auth";
import { db } from "@/lib/db";
import { lockFinanceKey } from "@/lib/finance-locks";
import type { Prisma } from "@prisma/client";
import type { ApiResponse } from "@/types";
import type {
  RequestEmergencyWithdrawalInput,
  EmergencyFundMovementWithUser,
} from "@/schemas/emergency-fund";
import {
  calcFundBalanceAfterContribution,
  calcFundBalanceAfterWithdrawal,
  calcFundCoverageMonths,
  getMonthName,
} from "@/lib/finance-funds-logic";

/**
 * Agrega un movimiento a partir del saldo vigente. El fondo es continuo: el
 * saldo sale del último movimiento, sea del año que sea.
 *
 * El bloqueo evita que dos movimientos simultáneos partan del mismo saldo y uno
 * se pierda. La fecha siempre queda después de la del último movimiento, porque
 * el orden por `createdAt` es el que define cuál es el saldo actual.
 */
async function appendFundMovement<T>(
  build: (
    tx: Prisma.TransactionClient,
    fund: { balance: number; createdAt: Date }
  ) => Promise<T>
): Promise<T> {
  return db.$transaction(async (tx) => {
    await lockFinanceKey(tx, "emergency-fund");
    const last = await tx.emergencyFundMovement.findFirst({
      orderBy: { createdAt: "desc" },
      select: { balanceAfter: true, createdAt: true },
    });
    return build(tx, {
      balance: last?.balanceAfter ?? 0,
      createdAt: new Date(Math.max(Date.now(), last ? last.createdAt.getTime() + 1 : 0)),
    });
  });
}

// ---------------------------------------------------------------------------
// Get current fund balance
// ---------------------------------------------------------------------------

export async function getEmergencyFundBalance(): Promise<
  ApiResponse<{
    balance: number;
    lastMovementDate: Date | null;
    coverageMonths: number | null;
  }>
> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const lastMovement = await db.emergencyFundMovement.findFirst({
      orderBy: { createdAt: "desc" },
      select: { balanceAfter: true, createdAt: true },
    });

    const balance = lastMovement?.balanceAfter ?? 0;

    // Average monthly expenses (last 3 months)
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

    const recentExpenses = await db.transaction.aggregate({
      where: {
        type: "EXPENSE",
        status: "PAID",
        createdAt: { gte: threeMonthsAgo },
      },
      _sum: { amount: true },
    });

    const totalExpenses3m = recentExpenses._sum.amount ?? 0;
    const avgMonthlyExpenses = totalExpenses3m / 3;
    const coverageMonths = calcFundCoverageMonths(balance, avgMonthlyExpenses);

    return {
      success: true,
      data: {
        balance,
        lastMovementDate: lastMovement?.createdAt ?? null,
        coverageMonths,
      },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al obtener saldo del fondo",
    };
  }
}

// ---------------------------------------------------------------------------
// List movements
// ---------------------------------------------------------------------------

export async function getEmergencyFundMovements(
  filters?: { year?: number; type?: string }
): Promise<ApiResponse<EmergencyFundMovementWithUser[]>> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const where: Record<string, unknown> = {};
    if (filters?.year) where.year = filters.year;
    if (filters?.type) where.type = filters.type;

    const movements = await db.emergencyFundMovement.findMany({
      where,
      include: {
        authorizedBy: {
          select: { id: true, name: true, image: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    return { success: true, data: movements as EmergencyFundMovementWithUser[] };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al obtener movimientos del fondo",
    };
  }
}

// ---------------------------------------------------------------------------
// Record a contribution (called from profit distribution or monthly close)
// ---------------------------------------------------------------------------

export async function recordContribution(input: {
  amount: number;
  year: number;
  month: number;
  reason?: string;
  authorizedByUserId?: string;
}): Promise<ApiResponse<{ id: string; newBalance: number }>> {
  try {
    if (input.amount <= 0) {
      return { success: false, error: "El monto debe ser mayor a 0" };
    }

    const { movement, newBalance } = await appendFundMovement(async (tx, fund) => {
      const newBalance = calcFundBalanceAfterContribution(fund.balance, input.amount);
      const movement = await tx.emergencyFundMovement.create({
        data: {
          type: "CONTRIBUTION",
          amount: input.amount,
          balanceAfter: newBalance,
          year: input.year,
          month: input.month,
          reason:
            input.reason ??
            `Aporte automático - ${getMonthName(input.month)} ${input.year}`,
          authorizedByUserId: input.authorizedByUserId,
          createdAt: fund.createdAt,
        },
      });
      return { movement, newBalance };
    });

    return { success: true, data: { id: movement.id, newBalance } };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al registrar aporte al fondo",
    };
  }
}

// ---------------------------------------------------------------------------
// Request withdrawal
// ---------------------------------------------------------------------------

export async function requestWithdrawal(
  input: RequestEmergencyWithdrawalInput
): Promise<ApiResponse<{ id: string }>> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const authorizedByUserId = session.user.id;
    const movement = await appendFundMovement(async (tx, fund) => {
      const { valid } = calcFundBalanceAfterWithdrawal(fund.balance, input.amount);
      if (!valid) throw new Error(`Saldo insuficiente. Saldo actual: $${fund.balance.toFixed(2)}`);

      // Create withdrawal movement (pending authorization if required)
      return tx.emergencyFundMovement.create({
        data: {
          type: "WITHDRAWAL",
          amount: input.amount,
          balanceAfter: fund.balance - input.amount,
          year: input.year,
          month: input.month,
          reason: input.reason,
          authorizedByUserId,
          createdAt: fund.createdAt,
        },
      });
    });

    return { success: true, data: { id: movement.id } };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al solicitar retiro del fondo",
    };
  }
}

// ---------------------------------------------------------------------------
// Execute withdrawal (creates Transaction EXPENSE with category EMERGENCY_FUND)
// ---------------------------------------------------------------------------

export async function executeWithdrawal(
  movementId: string
): Promise<ApiResponse<{ transactionId: string }>> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    const movement = await db.emergencyFundMovement.findUnique({
      where: { id: movementId },
    });

    if (!movement) {
      return { success: false, error: "Movimiento no encontrado" };
    }
    if (movement.type !== "WITHDRAWAL") {
      return { success: false, error: "Solo se pueden ejecutar retiros" };
    }
    if (movement.relatedTransactionId) {
      return { success: false, error: "Este retiro ya fue ejecutado" };
    }

    // Create the expense transaction
    const result = await db.$transaction(async (tx) => {
      const transaction = await tx.transaction.create({
        data: {
          amount: movement.amount,
          type: "EXPENSE",
          status: "PAID",
          category: "OTROS",
          description: `Retiro fondo de emergencia - ${movement.reason ?? getMonthName(movement.month) + " " + movement.year}`,
          paidAt: new Date(),
        },
      });

      // Solo si nadie lo ejecutó mientras tanto; si no, se revierte el egreso.
      const { count } = await tx.emergencyFundMovement.updateMany({
        where: { id: movementId, relatedTransactionId: null },
        data: { relatedTransactionId: transaction.id },
      });
      if (count === 0) throw new Error("Este retiro ya fue ejecutado");

      return transaction;
    });

    return { success: true, data: { transactionId: result.id } };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al ejecutar retiro del fondo",
    };
  }
}

// ---------------------------------------------------------------------------
// Auto-contribute from monthly close (called by cron or monthly close hook)
// ---------------------------------------------------------------------------

export async function autoContributeFromClose(
  year: number,
  month: number,
  netProfit: number,
  authorizedByUserId?: string
): Promise<ApiResponse<{ contribution: number; skipped: boolean }>> {
  try {
    const { getFinanceSettingsWithFallback } = await import(
      "@/actions/finance-settings-actions"
    );
    const settings = await getFinanceSettingsWithFallback();
    const ef = settings.emergencyFund;

    if (!ef.enabled || !ef.autoContributeOnClose) {
      return { success: true, data: { contribution: 0, skipped: true } };
    }

    if (netProfit <= 0) {
      return { success: true, data: { contribution: 0, skipped: true } };
    }

    const { calcEmergencyContribution } = await import(
      "@/lib/finance-funds-logic"
    );
    // Comprobar y aportar bajo el mismo bloqueo: si el cierre se ejecuta dos
    // veces a la vez, el mes recibe un solo aporte.
    const contribution = await appendFundMovement(async (tx, fund) => {
      const existing = await tx.emergencyFundMovement.findFirst({
        where: { year, month, type: "CONTRIBUTION" },
        select: { id: true },
      });
      if (existing) return 0;

      const amount = calcEmergencyContribution(
        netProfit,
        ef.monthlyContributionPct,
        fund.balance,
        ef.minBalance,
        ef.enabled
      );
      if (amount <= 0) return 0;

      await tx.emergencyFundMovement.create({
        data: {
          type: "CONTRIBUTION",
          amount,
          balanceAfter: calcFundBalanceAfterContribution(fund.balance, amount),
          year,
          month,
          reason: `Aporte automático cierre mensual - ${getMonthName(month)} ${year}`,
          authorizedByUserId,
          createdAt: fund.createdAt,
        },
      });
      return amount;
    });

    if (contribution <= 0) {
      return { success: true, data: { contribution: 0, skipped: true } };
    }

    return { success: true, data: { contribution, skipped: false } };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error en aporte automático al fondo",
    };
  }
}

// ---------------------------------------------------------------------------
// Delete a movement (para corregir registros hechos por error)
// ---------------------------------------------------------------------------

export async function deleteEmergencyFundMovement(
  movementId: string
): Promise<ApiResponse<{ newBalance: number }>> {
  try {
    const session = await auth();
    if (!session?.user || session.user.role !== "ADMIN") {
      return { success: false, error: "No autorizado" };
    }

    return await db.$transaction(async (tx) => {
      await lockFinanceKey(tx, "emergency-fund");
      const movement = await tx.emergencyFundMovement.findUnique({ where: { id: movementId } });
      if (!movement) {
        return { success: false as const, error: "Movimiento no encontrado" };
      }

      // Recalcula el saldo de todos los movimientos sin el eliminado. Si algún
      // retiro quedara sin fondos, no se permite borrar.
      const remaining = await tx.emergencyFundMovement.findMany({
        where: { id: { not: movementId } },
        orderBy: { createdAt: "asc" },
        select: { id: true, type: true, amount: true, balanceAfter: true },
      });
      let balance = 0;
      const updates: Array<{ id: string; balanceAfter: number }> = [];
      for (const row of remaining) {
        balance = Math.round((balance + (row.type === "CONTRIBUTION" ? row.amount : -row.amount)) * 100) / 100;
        if (balance < 0) {
          return {
            success: false as const,
            error: "No se puede eliminar: hay retiros posteriores que se quedarían sin saldo. Elimina primero esos retiros.",
          };
        }
        if (row.balanceAfter !== balance) updates.push({ id: row.id, balanceAfter: balance });
      }

      await tx.emergencyFundMovement.delete({ where: { id: movementId } });
      // El retiro ejecutado generó un egreso; se elimina junto con el movimiento
      if (movement.relatedTransactionId) {
        await tx.transaction.deleteMany({ where: { id: movement.relatedTransactionId } });
      }
      for (const update of updates) {
        await tx.emergencyFundMovement.update({ where: { id: update.id }, data: { balanceAfter: update.balanceAfter } });
      }

      return { success: true as const, data: { newBalance: balance } };
    });
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al eliminar el movimiento",
    };
  }
}
