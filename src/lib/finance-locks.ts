import type { Prisma } from "@prisma/client";

/**
 * Serializa operaciones que leen un saldo y escriben a partir de él. La segunda
 * espera a que la primera confirme y entonces lee el valor ya actualizado. El
 * bloqueo se libera solo al terminar la transacción.
 */
export async function lockFinanceKey(tx: Prisma.TransactionClient, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}
