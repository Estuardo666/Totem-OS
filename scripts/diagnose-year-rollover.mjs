/**
 * Diagnóstico de SOLO LECTURA para la transición de año.
 *
 *   node --env-file=<archivo .env> scripts/diagnose-year-rollover.mjs
 *
 * Busca registros históricos cuya fecha es ambigua o cuyos totales pueden verse
 * distintos con las reglas nuevas. No corrige nada: abre una transacción
 * READ ONLY, así que PostgreSQL rechaza cualquier escritura. Muestra conteos,
 * montos e identificadores internos; nunca nombres, descripciones ni credenciales.
 */
import { PrismaClient } from "@prisma/client";

const DAY_1_AT_UTC_MIDNIGHT = (column) => `"${column}" = date_trunc('month', "${column}")`;
const UTC_MIDNIGHT = (column) => `"${column}" = date_trunc('day', "${column}")`;
const ECUADOR_MONTH = (column) => `to_char("${column}" - interval '5 hours', 'YYYY-MM')`;

const CHECKS = [
  {
    title: "Transacciones pagadas sin fecha de cobro",
    note: "Se cuentan en el mes en que se registraron. No inventar una fecha: completarla solo con un comprobante.",
    sql: `SELECT "type" AS tipo, ${ECUADOR_MONTH("createdAt")} AS mes, count(*)::int AS registros, round(sum("amount")::numeric, 2)::text AS monto
          FROM "Transaction" WHERE "status" = 'PAID' AND "paidAt" IS NULL GROUP BY 1, 2 ORDER BY 2, 1`,
  },
  {
    title: "Facturas pagadas sin fecha de cobro",
    note: "Se cuentan en el mes de generación.",
    sql: `SELECT to_char("generatedAt", 'YYYY-MM') AS mes, count(*)::int AS registros, round(sum("amount")::numeric, 2)::text AS monto
          FROM "Invoice" WHERE "status" = 'PAID' AND "paidAt" IS NULL GROUP BY 1 ORDER BY 1`,
  },
  {
    title: "Gastos del día 1 guardados como fecha de calendario",
    note: "La versión anterior los sumaba en el mes previo; ahora cuentan en su mes. Explica diferencias en meses ya revisados.",
    sql: `SELECT to_char("date", 'YYYY-MM') AS mes_correcto, to_char("date" - interval '1 day', 'YYYY-MM') AS mes_anterior_erroneo,
                 count(*)::int AS registros, round(sum("amount")::numeric, 2)::text AS monto
          FROM "Expense" WHERE ${DAY_1_AT_UTC_MIDNIGHT("date")} GROUP BY 1, 2 ORDER BY 1`,
  },
  {
    title: "Gastos con hora cuyo mes cambia según la zona horaria",
    note: "Registrados entre las 19:00 y la medianoche del último día del mes. Se leen en hora de Ecuador.",
    sql: `SELECT "id", ${ECUADOR_MONTH("date")} AS mes_ecuador, to_char("date", 'YYYY-MM') AS mes_utc, "amount"::text AS monto
          FROM "Expense" WHERE NOT (${UTC_MIDNIGHT("date")}) AND ${ECUADOR_MONTH("date")} <> to_char("date", 'YYYY-MM') ORDER BY "date"`,
  },
  {
    title: "Cobros programados del día 1 guardados a medianoche UTC",
    note: "Ambiguos: el cobro es del mes de la derecha, pero su momento exacto cae el último día del mes anterior en Ecuador. Revisar uno por uno.",
    sql: `SELECT "id", ${ECUADOR_MONTH("createdAt")} AS mes_ecuador, to_char("createdAt", 'YYYY-MM') AS mes_programado, "status" AS estado, "amount"::text AS monto
          FROM "Transaction" WHERE "description" LIKE '%Cobro mensual programado%' AND ${DAY_1_AT_UTC_MIDNIGHT("createdAt")} ORDER BY "createdAt"`,
  },
  {
    title: "Distribuciones aprobadas o pagadas de meses con gastos del día 1 mal asignados",
    note: "No se recalculan. La diferencia solo aplica a las calculadas desde el 30 de noviembre de 2026, cuando empezó el error; antes la asignación era correcta.",
    sql: `SELECT d."id", d."year" || '-' || lpad(d."month"::text, 2, '0') AS mes, d."status" AS estado, to_char(d."updatedAt" - interval '5 hours', 'YYYY-MM-DD') AS actualizada, d."totalProfit"::text AS utilidad_guardada,
                 round((COALESCE(next_month.total, 0) - COALESCE(own_month.total, 0))::numeric, 2)::text AS diferencia
          FROM "ProfitDistribution" d
          LEFT JOIN LATERAL (SELECT sum(e."amount") AS total FROM "Expense" e WHERE e."date" = make_timestamp(d."year", d."month", 1, 0, 0, 0)) own_month ON true
          LEFT JOIN LATERAL (SELECT sum(e."amount") AS total FROM "Expense" e WHERE e."date" = make_timestamp(d."year", d."month", 1, 0, 0, 0) + interval '1 month') next_month ON true
          WHERE d."status" IN ('APPROVED', 'PAID') AND COALESCE(own_month.total, 0) <> COALESCE(next_month.total, 0)
          ORDER BY d."year", d."month"`,
  },
  {
    title: "Posibles cobros duplicados del mismo cliente, mes y monto",
    note: "Confirmar con el cliente o el banco antes de anular alguno.",
    sql: `SELECT "clientId" AS cliente_id, to_char("generatedAt", 'YYYY-MM') AS mes, "amount"::text AS monto, count(*)::int AS facturas, string_agg("id", ', ' ORDER BY "createdAt") AS ids
          FROM "Invoice" WHERE "status" = 'PAID' GROUP BY 1, 2, 3 HAVING count(*) > 1 ORDER BY 2`,
  },
  {
    title: "Movimientos del fondo de emergencia que no continúan el saldo anterior",
    note: "El saldo guardado debería ser el anterior más o menos el movimiento.",
    sql: `SELECT "id", "type" AS tipo, "amount"::text AS monto, previo::text AS saldo_anterior, "balanceAfter"::text AS saldo_guardado
          FROM (SELECT *, COALESCE(lag("balanceAfter") OVER (ORDER BY "createdAt", "id"), 0) AS previo FROM "EmergencyFundMovement") m
          WHERE abs("balanceAfter" - (previo + CASE WHEN "type" = 'WITHDRAWAL' THEN -"amount" ELSE "amount" END)) > 0.005
            AND "balanceAfter" <> previo
          ORDER BY "createdAt"`,
  },
  {
    title: "Fechas de cobro futuras",
    note: "Un cobro no puede ser posterior a hoy.",
    sql: `SELECT 'Transaction' AS tabla, "id", to_char("paidAt", 'YYYY-MM-DD') AS fecha FROM "Transaction" WHERE "paidAt" > now() + interval '1 day'
          UNION ALL SELECT 'Invoice', "id", to_char("paidAt", 'YYYY-MM-DD') FROM "Invoice" WHERE "paidAt" > now() + interval '1 day'`,
  },
];

const prisma = new PrismaClient();
try {
  const results = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const rows = [];
      for (const check of CHECKS) rows.push(await tx.$queryRawUnsafe(check.sql));
      return rows;
    },
    { timeout: 60_000, maxWait: 15_000 }
  );
  CHECKS.forEach((check, index) => {
    const rows = results[index];
    console.log(`\n${index + 1}. ${check.title}: ${rows.length === 0 ? "sin hallazgos" : `${rows.length} fila(s)`}`);
    if (rows.length === 0) return;
    console.log(`   ${check.note}`);
    console.table(rows);
  });
} finally {
  await prisma.$disconnect();
}
