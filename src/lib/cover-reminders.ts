import { db } from "@/lib/db";
import { buildCoverReminder, COVER_LEAD_DAYS, type CoverReminderReel } from "@/lib/content-cover";
import { businessDayRange } from "@/lib/business-time";
import { calendarDateBeforeWhere } from "@/lib/finance-periods";
import { sendNotification } from "@/lib/system-notifications";
import { sendPushNotification } from "@/lib/system-push";

const DAY_MS = 24 * 60 * 60 * 1000;
const TYPE = "COVER_REMINDER";
const URL_COVERS = "/content/dashboard?cola=covers";

/**
 * Avisa a cada persona de las portadas que faltan en sus reels, y a
 * administración de las de todos. Va por la app y por push, nunca por WhatsApp:
 * el bot usa un cliente no oficial que puso en riesgo la cuenta.
 */
export async function sendCoverReminders(now = new Date()) {
  const { start: dayStart } = businessDayRange(now);
  const dayAfterLead = new Date(dayStart.getTime() + (COVER_LEAD_DAYS + 1) * DAY_MS);

  const tasks = await db.contentTask.findMany({
    where: {
      type: "REEL",
      status: { notIn: ["PUBLISHED", "PAUSED", "CANCELLED", "REJECTED"] },
      client: { status: { not: "INACTIVE" } },
      ...calendarDateBeforeWhere("scheduledAt", dayAfterLead),
    },
    select: {
      title: true, type: true, status: true, scheduledAt: true, coverImageUrl: true, coverReadyAt: true,
      assignedEditorId: true, assignedCommunityId: true, client: { select: { name: true } },
    },
  });
  if (tasks.length === 0) return { recipients: 0, notified: 0 };

  const assigned = new Set(tasks.flatMap((task) => [task.assignedEditorId, task.assignedCommunityId]).filter((id): id is string => id !== null));
  const [users, alreadySent] = await Promise.all([
    db.user.findMany({
      where: { OR: [{ roleCode: "ADMIN" }, { id: { in: [...assigned] } }] },
      select: { id: true, roleCode: true },
    }),
    // Vercel puede repetir una ejecución: nadie recibe dos avisos el mismo día.
    db.notification.findMany({ where: { type: TYPE, createdAt: { gte: dayStart } }, select: { userId: true } }),
  ]);
  const done = new Set(alreadySent.map((notification) => notification.userId));

  let notified = 0;
  for (const user of users) {
    if (done.has(user.id)) continue;
    const reels: CoverReminderReel[] = tasks
      .filter((task) => user.roleCode === "ADMIN" || task.assignedEditorId === user.id || task.assignedCommunityId === user.id)
      .map(({ client, ...task }) => ({ ...task, clientName: client.name }));
    const reminder = buildCoverReminder(reels, now);
    if (!reminder) continue;

    const [saved] = await Promise.all([
      sendNotification({ userId: user.id, message: `${reminder.title}: ${reminder.message}`, type: TYPE }),
      sendPushNotification({ title: reminder.title, message: reminder.message, userIds: [user.id], url: URL_COVERS }),
    ]);
    if (saved.success) notified++;
  }
  return { recipients: users.length, notified };
}
