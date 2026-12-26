"use server";

import { requireActor } from "@/lib/server-access";
import { taskScope, clientScope, shootScope, type AccessActor } from "@/lib/access-policy";
import {
  availableFactoryViews,
  buildClientPace,
  OPEN_TASK_STATUSES,
  pickFactoryView,
  type ClientPace,
  type FactoryTask,
  type FactoryView,
} from "@/lib/content-factory";
import { countPendingReviewEntries, getLatestPendingReviewMessage } from "@/lib/content-review";
import { db } from "@/lib/db";
import type { ApiResponse } from "@/types";
import type { Prisma } from "@prisma/client";
import { calendarDateWhere, currentPeriod, instantWhere, parsePeriod, periodRange, type Period } from "@/lib/finance-periods";

const DAY_MS = 24 * 60 * 60 * 1000;

const personSelect = { id: true, name: true, image: true } satisfies Prisma.UserSelect;
const clientSelect = { id: true, name: true, logo: true, color: true } satisfies Prisma.ClientSelect;

const factoryTaskSelect = {
  id: true,
  title: true,
  type: true,
  status: true,
  priority: true,
  dueDate: true,
  scheduledAt: true,
  updatedAt: true,
  publishedAt: true,
  metrics: { select: { id: true } },
  postCopy: true,
  coverImageUrl: true,
  coverReadyAt: true,
  scriptUrl: true,
  clientFeedback: true,
  assignedEditorId: true,
  assignedCommunityId: true,
  client: { select: clientSelect },
  assignedEditor: { select: personSelect },
  assignedCommunity: { select: personSelect },
} satisfies Prisma.ContentTaskSelect;

const shootSelect = {
  id: true,
  title: true,
  startTime: true,
  endTime: true,
  address: true,
  mapLink: true,
  scriptUrl: true,
  notes: true,
  client: { select: clientSelect },
  crew: { select: personSelect },
} satisfies Prisma.ShootSelect;

export type FactoryShoot = Prisma.ShootGetPayload<{ select: typeof shootSelect }>;

export type CalendarTask = Pick<FactoryTask, "id" | "title" | "type" | "status" | "client"> & { date: Date };

export interface DashboardData {
  view: FactoryView;
  /** Más de una solo para administración o para quien trabaja en los dos papeles. */
  availableViews: FactoryView[];
  /** Momento con el que se calculó todo: servidor y navegador muestran lo mismo. */
  now: Date;
  /** Piezas abiertas de la vista y publicadas con fecha en los próximos días. */
  tasks: FactoryTask[];
  clientPace: ClientPace[];
  nextShoots: FactoryShoot[];
  calendar: { period: Period; shoots: FactoryShoot[]; tasks: CalendarTask[] };
}

/** Piezas de la persona en el papel de cada vista; administración ve las de todos. */
function viewScope(actor: AccessActor, view: FactoryView): Prisma.ContentTaskWhereInput {
  if (actor.role === "ADMIN") return taskScope(actor);
  return view === "community" ? { assignedCommunityId: actor.userId } : { assignedEditorId: actor.userId };
}

async function resolveViews(actor: AccessActor): Promise<FactoryView[]> {
  if (actor.role === "ADMIN") return availableFactoryViews({ role: actor.role, specialty: null, hasOtherWork: false });
  const user = await db.user.findUnique({ where: { id: actor.userId }, select: { specialty: true } });
  const base = { role: actor.role, specialty: user?.specialty };
  const [, other] = availableFactoryViews({ ...base, hasOtherWork: true });
  const otherWork = await db.contentTask.count({
    where: { AND: [viewScope(actor, other)], status: { in: OPEN_TASK_STATUSES }, client: { status: { not: "INACTIVE" } } },
  });
  return availableFactoryViews({ ...base, hasOtherWork: otherWork > 0 });
}

/** Contratado, publicado y con fecha en el mes en curso, por cliente. */
async function loadClientPace(actor: AccessActor, now: Date): Promise<ClientPace[]> {
  const clients = await db.client.findMany({
    where: { AND: [clientScope(actor)], status: { in: ["ACTIVE", "DEBT"] }, OR: [{ monthlyReels: { gt: 0 } }, { monthlyFlyers: { gt: 0 } }] },
    select: { ...clientSelect, monthlyReels: true, monthlyFlyers: true },
  });
  if (clients.length === 0) return [];

  const month = periodRange(currentPeriod(now));
  const inPlan = { clientId: { in: clients.map((client) => client.id) }, type: { in: ["REEL", "FLYER"] } };
  const [published, planned] = await Promise.all([
    db.contentTask.groupBy({
      by: ["clientId", "type"],
      where: { ...inPlan, status: "PUBLISHED", publishedAt: instantWhere(month) },
      _count: { _all: true },
    }),
    db.contentTask.groupBy({
      by: ["clientId", "type"],
      where: { ...inPlan, status: { in: OPEN_TASK_STATUSES }, ...calendarDateWhere("scheduledAt", month) },
      _count: { _all: true },
    }),
  ]);
  const total = (rows: typeof published, clientId: string, type: string) =>
    rows.find((row) => row.clientId === clientId && row.type === type)?._count._all ?? 0;

  return buildClientPace(
    clients.map(({ monthlyReels, monthlyFlyers, ...client }) => ({
      client,
      plan: { reels: monthlyReels, flyers: monthlyFlyers },
      published: { reels: total(published, client.id, "REEL"), flyers: total(published, client.id, "FLYER") },
      planned: { reels: total(planned, client.id, "REEL"), flyers: total(planned, client.id, "FLYER") },
    })),
    now,
  );
}

/**
 * Datos del dashboard de Content Factory para la vista de la persona.
 * `view` y `month` llegan de la URL: solo se aceptan valores permitidos.
 */
export async function getContentDashboardData(
  request: { view?: string; month?: string } = {},
): Promise<ApiResponse<DashboardData>> {
  try {
    const actor = await requireActor("content.read");
    const now = new Date();
    const availableViews = await resolveViews(actor);
    const view = pickFactoryView(availableViews, request.view);
    const period = parsePeriod(request.month) ?? currentPeriod(now);
    const month = periodRange(period);
    const scope = viewScope(actor, view);
    const activeClient = { client: { status: { not: "INACTIVE" } } };
    // En edición manda la entrega; en publicación, el día en que sale la pieza.
    const calendarField = view === "editor" ? "dueDate" : "scheduledAt";
    const yesterday = new Date(now.getTime() - DAY_MS);
    const weekAhead = new Date(now.getTime() + 8 * DAY_MS);
    // Las métricas las carga administración, unos días después de publicar.
    const metricsDue = { gte: new Date(now.getTime() - 30 * DAY_MS), lte: new Date(now.getTime() - 7 * DAY_MS) };

    const [taskRows, clientPace, nextShoots, calendarShoots, calendarTasks] = await Promise.all([
      db.contentTask.findMany({
        where: {
          AND: [scope, activeClient],
          OR: [
            { status: { in: OPEN_TASK_STATUSES } },
            { status: "PUBLISHED", scheduledAt: { gte: yesterday, lt: weekAhead } },
            ...(view === "general" ? [{ status: "PUBLISHED", publishedAt: metricsDue, metrics: null }] : []),
          ],
        },
        select: factoryTaskSelect,
      }),
      // Quien edita no decide qué se planifica: el ritmo por cliente no le aporta.
      view === "editor" ? [] : loadClientPace(actor, now),
      db.shoot.findMany({
        where: { AND: [shootScope(actor)], status: "SCHEDULED", startTime: { gte: now } },
        take: 5,
        select: shootSelect,
        orderBy: { startTime: "asc" },
      }),
      db.shoot.findMany({
        where: { AND: [shootScope(actor)], startTime: instantWhere(month) },
        select: shootSelect,
        orderBy: { startTime: "asc" },
      }),
      db.contentTask.findMany({
        where: {
          AND: [scope, activeClient, calendarDateWhere(calendarField, month)],
          status: { in: [...OPEN_TASK_STATUSES, "PUBLISHED"] },
        },
        select: {
          id: true, title: true, type: true, status: true, dueDate: true, scheduledAt: true,
          client: { select: clientSelect },
        },
        orderBy: { [calendarField]: "asc" },
      }),
    ]);

    return {
      success: true,
      data: {
        view,
        availableViews,
        now,
        tasks: taskRows.map(({ clientFeedback, publishedAt, metrics, ...task }) => ({
          ...task,
          needsMetrics: view === "general" && metrics === null && publishedAt !== null && publishedAt <= metricsDue.lte,
          pendingChanges: countPendingReviewEntries(clientFeedback),
          latestChange: getLatestPendingReviewMessage(clientFeedback),
        })),
        clientPace,
        nextShoots,
        calendar: {
          period,
          shoots: calendarShoots,
          tasks: calendarTasks.flatMap(({ dueDate, scheduledAt, ...task }) => {
            const date = view === "editor" ? dueDate : scheduledAt;
            return date ? [{ ...task, date }] : [];
          }),
        },
      },
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al obtener datos del dashboard",
    };
  }
}
