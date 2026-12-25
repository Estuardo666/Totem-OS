import { calendarDateWhere, instantWhere, type PeriodRange } from "./finance-periods.ts";

export type TreasuryPositionInput = {
  collectedCash: number;
  directCashOut: number;
  operatingCashOut: number;
  savingsContributions: number;
  savingsWithdrawals: number;
  pendingReimbursements: number;
  pendingExpenseTransactions: number;
  pendingCompensation: number;
};

const roundCurrency = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export function isExpensePaidFromCompanyCash(expense: {
  paidByUserId: string | null;
  reimbursed: boolean;
}) {
  return expense.paidByUserId === null || expense.reimbursed;
}

export function calculateTreasuryPosition(input: TreasuryPositionInput) {
  const paidCashOut = roundCurrency(input.directCashOut + input.operatingCashOut);
  const availableToAllocate = roundCurrency(input.collectedCash - paidCashOut);
  const transferredToSavings = roundCurrency(input.savingsContributions);
  const withdrawnFromSavings = roundCurrency(input.savingsWithdrawals);
  const pendingCommitments = roundCurrency(
    input.pendingReimbursements +
      input.pendingExpenseTransactions +
      input.pendingCompensation
  );
  const operatingEndingBalance = roundCurrency(
    availableToAllocate - transferredToSavings + withdrawnFromSavings
  );

  return {
    paidCashOut,
    availableToAllocate,
    transferredToSavings,
    withdrawnFromSavings,
    pendingCommitments,
    operatingEndingBalance,
  };
}

export type DateWindow = { gte: Date; lte: Date } | { gte: Date; lt: Date };

/**
 * Caja = fecha real del movimiento. Una transacción de un mes anterior
 * (pago atrasado) conserva su devengo en `createdAt` pero entra o sale del
 * banco en `paidAt`. Sin `paidAt` (registros anteriores a la columna) se usa
 * el devengo.
 */
export function transactionCashDateWhere(window: DateWindow) {
  return { OR: [{ paidAt: window }, { paidAt: null, createdAt: window }] };
}

/**
 * `generatedAt` puede ser una fecha de calendario (medianoche UTC): `accrual`
 * es el filtro que la lee como tal.
 */
export function invoiceCashDateWhere<Accrual extends object = { generatedAt: DateWindow }>(
  window: DateWindow,
  accrual: Accrual = { generatedAt: window } as unknown as Accrual
) {
  return { OR: [{ paidAt: window }, { paidAt: null, ...accrual }] };
}

/** Filtros de caja de un período: el dinero que entró o salió dentro de él. */
export function periodCashWhere(range: PeriodRange) {
  const window = instantWhere(range);
  return {
    transactions: transactionCashDateWhere(window),
    invoices: invoiceCashDateWhere(window, calendarDateWhere("generatedAt", range)),
  };
}
