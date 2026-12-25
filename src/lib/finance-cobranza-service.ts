/**
 * Servicio de Cobranza - Gestiona OVERDUE detection y alertas de cobro
 * Funciona con cron jobs para ejecutarse diariamente
 */

import { db } from "@/lib/db";
import { enqueueClientGroupWhatsApp, enqueueWhatsApp, normalizePhone } from "@/lib/whatsapp/enqueue";
import { getWhatsAppConfig } from "@/lib/whatsapp/config";
import { paymentReminderText } from "@/lib/whatsapp/templates";
import { businessDayRange } from "@/lib/business-time";
import { calendarDateBeforeWhere, calendarDaysBetween, ecuadorCalendarDate, toCalendarDate } from "@/lib/finance-periods";

interface CobranzaResult {
  overdueCount: number;
  alertCount: number;
  alertsSent: number;
}

/**
 * `Invoice.dueDate` es un día de calendario guardado a medianoche UTC. Leído
 * como momento son las 19:00 del día anterior en Ecuador, y la factura vencía
 * (y se avisaba) un día antes. Aquí vence cuando ese día ya terminó.
 */
function dueBefore(daysAgo: number, now: Date) {
  const startOfToday = businessDayRange(now).start;
  return calendarDateBeforeWhere("dueDate", new Date(startOfToday.getTime() - daysAgo * 86_400_000));
}

const daysPastDue = (dueDate: Date | null, now: Date) =>
  dueDate ? calendarDaysBetween(dueDate, ecuadorCalendarDate(now)) : 0;

/** Encola recordatorios de cliente; la cola permanece cerrada si el bot está pausado. */
export async function enqueueWhatsAppPaymentReminders(now = new Date()) {
  const config = await getWhatsAppConfig();
  if (config.paused || !config.clientsEnabled) return { checked: 0, enqueued: 0, skipped: "disabled" as const };

  const from = new Date(now.getTime() - 3 * 86_400_000 - 24 * 60 * 60 * 1000);
  const through = new Date(now.getTime() + 4 * 86_400_000);
  const invoices = await db.invoice.findMany({
    where: { status: { in: ["PENDING", "SENT", "OVERDUE"] }, dueDate: { gte: from, lt: through } },
    include: { client: { select: { id: true, name: true, paymentReminderTarget: true, whatsappPhone: true } } },
  });
  let enqueued = 0;
  for (const invoice of invoices) {
    if (!invoice.dueDate) continue;
    const pastDue = daysPastDue(invoice.dueDate, now);
    // Si el vencimiento tiene hora, además deben haber pasado 72 horas reales.
    const has72hElapsed = now.getTime() - invoice.dueDate.getTime() >= 72 * 60 * 60 * 1000;
    const stage = pastDue === -3 ? "before" : pastDue === 0 ? "due" : pastDue >= 3 && has72hElapsed ? "after72h" : null;
    if (!stage) continue;
    const personal = invoice.client.paymentReminderTarget === "PERSONAL";
    const dedupeKey = `pay:${invoice.id}:${stage}`;
    const timing = stage === "before" ? "vence en 3 días" : stage === "due" ? "vence hoy" : "venció hace 3 días";
    const body = paymentReminderText({
      clientName: invoice.client.name,
      timing,
      dueDate: toCalendarDate(invoice.dueDate).toLocaleDateString("es-EC", { timeZone: "UTC" }),
      amount: invoice.amount,
      isGroup: !personal,
      amountsInGroups: config.amountsInGroups,
      variantKey: dedupeKey,
    });
    try {
      const result = personal
        ? invoice.client.whatsappPhone
          ? await enqueueWhatsApp({ to: `${normalizePhone(invoice.client.whatsappPhone)}@s.whatsapp.net`, body, kind: "PAYMENT_REMINDER", dedupeKey })
          : null
        : await enqueueClientGroupWhatsApp({ clientId: invoice.client.id, purpose: "PAYMENT", body, kind: "PAYMENT_REMINDER", dedupeKey });
      if (result && "id" in result && result.created) enqueued++;
    } catch {
      // Do not log invoice details or database/transport exceptions.
    }
  }
  return { checked: invoices.length, enqueued };
}

/**
 * Verifica y marca facturas vencidas automáticamente
 * Si dueDate < hoy y status no es PAID → OVERDUE
 * Notifica a admins cuando una factura se vuelve OVERDUE
 */
export async function checkAndMarkOverdueInvoices(): Promise<CobranzaResult> {
  const today = new Date();
  const result: CobranzaResult = {
    overdueCount: 0,
    alertCount: 0,
    alertsSent: 0,
  };

  try {
    // 1. Obtener facturas PENDING/SENT cuya dueDate ya pasó
    const overdueInvoices = await db.invoice.findMany({
      where: {
        status: { in: ["PENDING", "SENT"] },
        ...dueBefore(0, today),
      },
      include: {
        client: {
          select: {
            id: true,
            name: true,
            logo: true,
          },
        },
      },
    });

    result.overdueCount = overdueInvoices.length;

    // 2. Marcar como OVERDUE y notificar
    for (const invoice of overdueInvoices) {
      try {
        // Solo si sigue pendiente: alguien pudo cobrarla desde la lectura.
        const { count } = await db.invoice.updateMany({
          where: { id: invoice.id, status: { in: ["PENDING", "SENT"] } },
          data: { status: "OVERDUE" },
        });
        if (count === 0) continue;

        // Enviar notificación a admins
        const daysOverdue = daysPastDue(invoice.dueDate, today);

        const { sendNotification } = await import("@/lib/system-notifications");
        const admins = await db.user.findMany({
          where: { roleCode: "ADMIN" },
          select: { id: true },
        });

        for (const admin of admins) {
          await sendNotification({
            userId: admin.id,
            message: `⚠️ FACTURA VENCIDA: ${invoice.client.name} - $${invoice.amount} (${daysOverdue} días atrasada)`,
            type: "COBRANZA_ALERT",
          });
        }

        // Notificación PUSH
        const { sendPushNotification } = await import("@/lib/system-push");
        await sendPushNotification({
          title: "Factura Vencida",
          message: `${invoice.client.name} • $${invoice.amount} (${daysOverdue}d vencida)`,
          userIds: admins.map((a) => a.id),
          url: `/finance?invoiceId=${invoice.id}`,
          imageUrl: invoice.client.logo || undefined,
        });

        result.alertsSent++;
      } catch (error) {
        console.error(`Error procesando factura overdue ${invoice.id}:`, error);
      }
    }

    console.log(`✅ Cobranza: ${result.overdueCount} facturas marcadas OVERDUE, ${result.alertsSent} notificaciones enviadas`);
    return result;
  } catch (error) {
    console.error("❌ Error en checkAndMarkOverdueInvoices:", error);
    throw error;
  }
}

/**
 * Verifica pagos 72 horas después del vencimiento
 * Si una factura llevaba vencida más de 72 horas y sigue OVERDUE
 * → Alerta especial a admins para cobro inmediato
 */
export async function checkPaymentAlerts72Hours(): Promise<CobranzaResult> {
  const today = new Date();

  const result: CobranzaResult = {
    overdueCount: 0,
    alertCount: 0,
    alertsSent: 0,
  };

  try {
    // 1. Obtener facturas OVERDUE que vencieron hace más de 72 horas
    const criticalInvoices = await db.invoice.findMany({
      where: {
        status: "OVERDUE",
        ...dueBefore(2, today), // venció hace 3 días o más
      },
      include: {
        client: {
          select: {
            id: true,
            name: true,
            contactEmails: true,
          },
        },
      },
    });

    result.alertCount = criticalInvoices.length;

    // 2. Enviar alertas críticas
    for (const invoice of criticalInvoices) {
      try {
        const daysOverdue = daysPastDue(invoice.dueDate, today);

        const { sendNotification } = await import("@/lib/system-notifications");
        const { sendPushNotification } = await import("@/lib/system-push");

        const admins = await db.user.findMany({
          where: { roleCode: "ADMIN" },
          select: { id: true },
        });

        // Notificación in-app (CRÍTICA)
        for (const admin of admins) {
          await sendNotification({
            userId: admin.id,
            message: `🚨 CRÍTICO: ${invoice.client.name} - $${invoice.amount} ESTÁ ${daysOverdue} DÍAS VENCIDA - COBRO INMEDIATO REQUERIDO`,
            type: "COBRANZA_CRITICAL",
          });
        }

        // Push notification (rojo, prioritario)
        await sendPushNotification({
          title: "🚨 ALERTA CRÍTICA DE COBRANZA",
          message: `${invoice.client.name} - $${invoice.amount} vencida ${daysOverdue} días`,
          userIds: admins.map((a) => a.id),
          url: `/finance?invoiceId=${invoice.id}`,
          data: {
            priority: "CRITICAL",
            daysOverdue: daysOverdue.toString(),
          },
        });

        result.alertsSent++;
      } catch (error) {
        console.error(`Error en alerta crítica ${invoice.id}:`, error);
      }
    }

    console.log(`✅ Alertas 72h: ${result.alertCount} facturas críticas detectadas, ${result.alertsSent} alertas enviadas`);
    return result;
  } catch (error) {
    console.error("❌ Error en checkPaymentAlerts72Hours:", error);
    throw error;
  }
}

/**
 * Obtiene resumen de cobranzas pendientes
 */
export async function getCobranzaSummary() {
  try {
    const today = new Date();

    // Resumen por estado
    const [pendingCount, sentCount, overdueCount, overdueSum, critical72hCount, critical72hSum] = await Promise.all([
      db.invoice.count({ where: { status: "PENDING" } }),
      db.invoice.count({ where: { status: "SENT" } }),
      db.invoice.count({ where: { status: "OVERDUE" } }),
      db.invoice.aggregate({
        where: { status: "OVERDUE" },
        _sum: { amount: true },
      }),
      db.invoice.count({
        where: {
          status: "OVERDUE",
          ...dueBefore(2, today),
        },
      }),
      db.invoice.aggregate({
        where: {
          status: "OVERDUE",
          ...dueBefore(2, today),
        },
        _sum: { amount: true },
      }),
    ]);

    return {
      pending: {
        count: pendingCount,
        pendingApproval: true,
      },
      sent: {
        count: sentCount,
        awaiting: true,
      },
      overdue: {
        count: overdueCount,
        amount: overdueSum._sum?.amount || 0,
      },
      critical72h: {
        count: critical72hCount,
        amount: critical72hSum._sum?.amount || 0,
        action: "COBRO_INMEDIATO",
      },
    };
  } catch (error) {
    console.error("❌ Error en getCobranzaSummary:", error);
    throw error;
  }
}
