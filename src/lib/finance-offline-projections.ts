import {
  calendarDaysBetween,
  calendarPeriod,
  comparePeriods,
  currentPeriod,
  ecuadorCalendarDate,
  noonOfPeriodDay,
  parsePeriod,
} from "./finance-periods.ts";
import type {
  ExpensesSnapshot,
  FinanceOfflineQueueItem,
  OfflineClientOption,
  OfflineUserOption,
  ReceivablesSnapshot,
  TransactionsSnapshot,
} from "@/lib/finance-offline-types";

function appendPendingLabel(value: string | undefined, fallback: string) {
  const resolved = value?.trim() || fallback;
  return resolved.includes("Sin sincronizar")
    ? resolved
    : `${resolved} (Sin sincronizar)`;
}

function getClient(clientId: string | undefined, clients: OfflineClientOption[]) {
  if (!clientId) return undefined;
  return clients.find((client) => client.id === clientId);
}

function getUserNames(userIds: string[], users: OfflineUserOption[]) {
  const names = userIds
    .map((userId) => users.find((user) => user.id === userId)?.name?.trim())
    .filter((name): name is string => Boolean(name));

  if (names.length === 0) return undefined;
  if (names.length === 1) return names[0];
  return `${names[0]} + ${names.length - 1}`;
}

function sortTransactions(transactions: TransactionsSnapshot) {
  return [...transactions].sort(
    (left, right) =>
      new Date(right.activityAt ?? right.date).getTime() - new Date(left.activityAt ?? left.date).getTime()
  );
}

function parseRecurringId(recurringId: string) {
  const match = recurringId.match(/^recurring-(.+)-(\d{4})-(\d{1,2})$/);
  return { clientId: match?.[1], month: match ? `${match[2]}-${match[3].padStart(2, "0")}` : undefined };
}

/** Misma fecha que tendrá el movimiento en el servidor según el mes al que corresponde. */
function periodDate(month: string | undefined, queuedAt: string) {
  const createdAt = new Date(queuedAt);
  const period = parsePeriod(month);
  return period && comparePeriods(period, currentPeriod(createdAt)) < 0 ? noonOfPeriodDay(period, 31) : createdAt;
}

const isCurrentMonth = (date: Date) => comparePeriods(calendarPeriod(date), currentPeriod()) === 0;

export function projectTransactionsSnapshot(
  snapshot: TransactionsSnapshot,
  queue: FinanceOfflineQueueItem[],
  clients: OfflineClientOption[],
  users: OfflineUserOption[]
) {
  const transactions = new Map(snapshot.map((item) => [item.id, item]));

  for (const queueItem of queue) {
    if (queueItem.kind === "CREATE_INVOICE") {
      const client = getClient(queueItem.payload.clientId, clients);
      transactions.set(queueItem.id, {
        id: queueItem.id,
        type: "INCOME",
        amount: queueItem.payload.amount,
        description: appendPendingLabel(
          undefined,
          `Factura - ${client?.name || "Cliente"}`
        ),
        date: queueItem.payload.generatedAt ?? new Date(queueItem.createdAt),
        clientName: client?.name,
        clientLogo: client?.logo ?? null,
        status: queueItem.payload.status,
        sourceType: "INVOICE",
      });
      continue;
    }

    if (queueItem.kind === "CREATE_EXPENSE") {
      const userIds = queueItem.payload.paidByUserIds ?? [];
      const client = getClient(queueItem.payload.clientId, clients);
      transactions.set(queueItem.id, {
        id: queueItem.id,
        type: "EXPENSE",
        amount: queueItem.payload.amount,
        description: appendPendingLabel(queueItem.payload.description, "Gasto"),
        date: queueItem.payload.date ?? new Date(queueItem.createdAt),
        clientName: client?.name,
        clientLogo: client?.logo ?? null,
        status: queueItem.payload.reimbursed ? "PAID" : "PENDING",
        category: queueItem.payload.category,
        sourceType: "EXPENSE",
        assignedToName: getUserNames(userIds, users),
        assignedToId: userIds[0],
      });
      continue;
    }

    if (queueItem.kind === "CREATE_TRANSACTION") {
      const client = getClient(
        queueItem.payload.relatedClientId ?? queueItem.payload.clientId,
        clients
      );
      transactions.set(queueItem.id, {
        id: queueItem.id,
        type: queueItem.payload.type,
        amount: queueItem.payload.amount,
        description: appendPendingLabel(
          queueItem.payload.description,
          queueItem.payload.type === "HONORARIOS"
            ? "Honorarios"
            : queueItem.payload.type === "EXPENSE"
              ? "Gasto"
              : "Transacción"
        ),
        date: periodDate(queueItem.payload.periodMonth, queueItem.createdAt),
        clientName: client?.name,
        clientLogo: client?.logo ?? null,
        status: queueItem.payload.status,
        category: queueItem.payload.category,
        sourceType: "TRANSACTION",
        assignedToName: queueItem.payload.userId
          ? getUserNames([queueItem.payload.userId], users)
          : undefined,
        assignedToId: queueItem.payload.userId,
        userId: queueItem.payload.userId,
      });
      continue;
    }

    if (queueItem.kind === "MARK_INVOICE_PAID") {
      const current = transactions.get(queueItem.payload.invoiceId);
      if (current) {
        transactions.set(queueItem.payload.invoiceId, {
          ...current,
          status: "PAID",
        });
      }
      continue;
    }

    if (queueItem.kind === "MARK_TRANSACTION_PAID") {
      const current = transactions.get(queueItem.payload.transactionId);
      if (current) {
        transactions.set(queueItem.payload.transactionId, {
          ...current,
          status: "PAID",
        });
      }
      continue;
    }

    if (queueItem.kind === "MARK_EXPENSE_REIMBURSED") {
      const current = transactions.get(queueItem.payload.expenseId);
      if (current) {
        transactions.set(queueItem.payload.expenseId, {
          ...current,
          status: "PAID",
        });
      }
      continue;
    }

    if (queueItem.kind === "MARK_RECURRING_PAID") {
      const { clientId, month } = parseRecurringId(queueItem.payload.recurringId);
      const client = getClient(clientId, clients);

      transactions.set(queueItem.id, {
        id: queueItem.id,
        type: "INCOME",
        amount: queueItem.payload.amount,
        description: appendPendingLabel(
          undefined,
          `Cobro recurrente - ${client?.name || "Cliente"}`
        ),
        date: periodDate(month, queueItem.createdAt),
        clientName: client?.name,
        clientLogo: client?.logo ?? null,
        status: "PAID",
        sourceType: "INVOICE",
      });
    }
  }

  return sortTransactions(Array.from(transactions.values()));
}

function computeDaysOverdue(date: Date) {
  return calendarDaysBetween(date, ecuadorCalendarDate());
}

export function projectReceivablesSnapshot(
  snapshot: ReceivablesSnapshot,
  queue: FinanceOfflineQueueItem[],
  clients: OfflineClientOption[]
) {
  const receivables = new Map(
    snapshot.pendingTransactions.map((item) => [item.id, item])
  );

  for (const queueItem of queue) {
    if (
      queueItem.kind === "CREATE_INVOICE" &&
      queueItem.payload.status !== "PAID"
    ) {
      const client = getClient(queueItem.payload.clientId, clients);
      const date =
        queueItem.payload.dueDate ??
        queueItem.payload.generatedAt ??
        new Date(queueItem.createdAt);

      receivables.set(queueItem.id, {
        id: queueItem.id,
        clientName: client?.name,
        clientLogo: client?.logo ?? null,
        description: appendPendingLabel(undefined, `Factura - ${client?.name || "Cliente"}`),
        amount: queueItem.payload.amount,
        date,
        daysOverdue: computeDaysOverdue(date),
        status: "PENDING",
        sourceType: "INVOICE",
      });
      continue;
    }

    if (
      queueItem.kind === "CREATE_TRANSACTION" &&
      queueItem.payload.type === "INCOME" &&
      queueItem.payload.status !== "PAID"
    ) {
      const client = getClient(
        queueItem.payload.relatedClientId ?? queueItem.payload.clientId,
        clients
      );
      const date = periodDate(queueItem.payload.periodMonth, queueItem.createdAt);

      receivables.set(queueItem.id, {
        id: queueItem.id,
        clientName: client?.name,
        clientLogo: client?.logo ?? null,
        description: appendPendingLabel(
          queueItem.payload.description,
          "Ingreso pendiente"
        ),
        amount: queueItem.payload.amount,
        date,
        daysOverdue: computeDaysOverdue(date),
        status: "PENDING",
        sourceType: "TRANSACTION",
      });
      continue;
    }

    if (queueItem.kind === "MARK_INVOICE_PAID") {
      receivables.delete(queueItem.payload.invoiceId);
      continue;
    }

    if (queueItem.kind === "MARK_TRANSACTION_PAID") {
      receivables.delete(queueItem.payload.transactionId);
      continue;
    }

    if (queueItem.kind === "MARK_RECURRING_PAID") {
      receivables.delete(queueItem.payload.recurringId);
    }
  }

  const pendingTransactions = [...receivables.values()].sort(
    (left, right) => right.date.getTime() - left.date.getTime()
  );

  const totalReceivable = pendingTransactions.reduce(
    (sum, transaction) => sum + transaction.amount,
    0
  );

  return {
    totalReceivable,
    clientsWithDebt: new Set(
      pendingTransactions.map((transaction) => transaction.clientName || transaction.id)
    ).size,
    monthProjection:
      snapshot.monthProjection +
      queue
        .filter(
          (item) =>
            item.kind === "CREATE_INVOICE" &&
            item.payload.status !== "PAID" &&
            isCurrentMonth(item.payload.generatedAt ?? new Date(item.createdAt))
        )
        .reduce((sum, item) => sum + (item.payload.amount ?? 0), 0),
    pendingTransactions,
  };
}

export function projectExpensesSnapshot(
  snapshot: ExpensesSnapshot,
  queue: FinanceOfflineQueueItem[],
  users: OfflineUserOption[],
  clients: OfflineClientOption[],
  viewedMonth?: string
) {
  // Todo se calcula sobre el mes consultado, que puede no ser el actual.
  const period = parsePeriod(viewedMonth) ?? currentPeriod();
  const isInPeriod = (date: Date) => comparePeriods(calendarPeriod(date), period) === 0;
  const expenses = new Map(snapshot.expenses.map((item) => [item.id, item]));

  for (const queueItem of queue) {
    if (queueItem.kind === "CREATE_EXPENSE") {
      const date = queueItem.payload.date ?? new Date(queueItem.createdAt);
      if (!isInPeriod(date)) continue;
      const userIds = queueItem.payload.paidByUserIds ?? [];
      const client = getClient(queueItem.payload.clientId, clients);

      expenses.set(queueItem.id, {
        id: queueItem.id,
        description: appendPendingLabel(queueItem.payload.description, "Gasto"),
        amount: queueItem.payload.amount,
        category: queueItem.payload.category,
        date,
        status: queueItem.payload.reimbursed ? "REIMBURSED" : "PENDING",
        assignedToName: getUserNames(userIds, users),
        assignedToId: userIds[0],
        reimbursed: queueItem.payload.reimbursed ?? false,
        clientId: queueItem.payload.clientId,
        clientName: client?.name,
        sourceType: "EXPENSE",
      });
      continue;
    }

    if (
      queueItem.kind === "CREATE_TRANSACTION" &&
      queueItem.payload.type === "EXPENSE"
    ) {
      const date = periodDate(queueItem.payload.periodMonth, queueItem.createdAt);
      if (!isInPeriod(date)) continue;
      const client = getClient(
        queueItem.payload.relatedClientId ?? queueItem.payload.clientId,
        clients
      );

      expenses.set(queueItem.id, {
        id: queueItem.id,
        description: appendPendingLabel(queueItem.payload.description, "Gasto"),
        amount: queueItem.payload.amount,
        category: queueItem.payload.category || "OTROS",
        date,
        status: queueItem.payload.status,
        assignedToName: queueItem.payload.assignedToId
          ? getUserNames([queueItem.payload.assignedToId], users)
          : undefined,
        assignedToId: queueItem.payload.assignedToId,
        reimbursed: queueItem.payload.status === "PAID",
        clientId: queueItem.payload.relatedClientId ?? queueItem.payload.clientId,
        clientName: client?.name,
        sourceType: "TRANSACTION",
      });
      continue;
    }

    if (queueItem.kind === "MARK_EXPENSE_REIMBURSED") {
      const current = expenses.get(queueItem.payload.expenseId);
      if (current) {
        expenses.set(queueItem.payload.expenseId, {
          ...current,
          status: "REIMBURSED",
          reimbursed: true,
        });
      }
      continue;
    }

    if (queueItem.kind === "MARK_TRANSACTION_PAID") {
      const current = expenses.get(queueItem.payload.transactionId);
      if (current) {
        expenses.set(queueItem.payload.transactionId, {
          ...current,
          status: "PAID",
          reimbursed: true,
        });
      }
    }
  }

  const projectedExpenses = [...expenses.values()].sort(
    (left, right) => right.date.getTime() - left.date.getTime()
  );

  const categoryMap = new Map<string, number>();
  const clientMap = new Map<string, number>();

  let reimbursedAmount = 0;
  let expensesWithoutClientCount = 0;
  let expensesWithoutClientAmount = 0;

  projectedExpenses.forEach((expense) => {
    categoryMap.set(
      expense.category,
      (categoryMap.get(expense.category) || 0) + expense.amount
    );

    if (expense.clientName) {
      clientMap.set(
        expense.clientName,
        (clientMap.get(expense.clientName) || 0) + expense.amount
      );
    } else {
      clientMap.set(
        "Sin cliente",
        (clientMap.get("Sin cliente") || 0) + expense.amount
      );
    }

    if (
      expense.assignedToId &&
      (expense.reimbursed || expense.status === "PAID" || expense.status === "REIMBURSED")
    ) {
      reimbursedAmount += expense.amount;
    }

    if (!expense.clientId && !expense.clientName) {
      expensesWithoutClientCount++;
      expensesWithoutClientAmount += expense.amount;
    }
  });

  return {
    ...snapshot,
    totalExpensesThisMonth: projectedExpenses
      .filter((expense) => isInPeriod(expense.date))
      .reduce((sum, expense) => sum + expense.amount, 0),
    pendingReimbursement: projectedExpenses
      .filter(
        (expense) =>
          Boolean(expense.assignedToId) &&
          !expense.reimbursed &&
          expense.status !== "PAID" &&
          expense.status !== "REIMBURSED"
      )
      .reduce((sum, expense) => sum + expense.amount, 0),
    expenses: projectedExpenses,
    categoryDistribution: [...categoryMap.entries()].map(([category, amount]) => ({
      category,
      amount,
    })),
    clientDistribution: [...clientMap.entries()].map(([clientName, amount]) => ({
      clientName,
      amount,
    })),
    reimbursedAmount,
    expensesWithoutClient: {
      count: expensesWithoutClientCount,
      amount: expensesWithoutClientAmount,
    },
  };
}