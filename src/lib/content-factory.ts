/**
 * Reglas del dashboard de Content Factory: qué vista ve cada persona, qué
 * piezas forman su cola y en qué orden. Funciones puras, sin base de datos ni
 * zona horaria del proceso: los días se cortan en el calendario de Ecuador.
 */
import { assertTaskChanges, type AccessActor } from "./access-policy.ts";
import { coverDueDate, isCoverPending } from "./content-cover.ts";
import { countsTowardTeamLateness, isCommunityStage } from "./content-task-lateness.ts";
import { calendarDay, calendarDaysBetween, daysInPeriod, ecuadorCalendarDate, type Period } from "./finance-periods.ts";
import type { CanonicalRole } from "./roles.ts";

// ---------------------------------------------------------------------------
// Vistas
// ---------------------------------------------------------------------------

export type FactoryView = "general" | "community" | "editor";
type TeamView = Exclude<FactoryView, "general">;

export const FACTORY_VIEW_LABELS: Record<FactoryView, string> = {
  general: "General",
  community: "Community",
  editor: "Edición",
};

/** Misma regla que el contador de pendientes: quien no es community trabaja como editor. */
export function teamViewFor(specialty: string | null | undefined): TeamView {
  return specialty?.toUpperCase().includes("COMMUNITY") ? "community" : "editor";
}

/**
 * Vistas disponibles, la primera es la inicial. Administración ve las tres; el
 * equipo ve la suya y, si además tiene piezas abiertas en el otro papel, también esa.
 */
export function availableFactoryViews(input: {
  role: CanonicalRole;
  specialty: string | null | undefined;
  hasOtherWork: boolean;
}): FactoryView[] {
  if (input.role === "ADMIN") return ["general", "community", "editor"];
  const own = teamViewFor(input.specialty);
  return input.hasOtherWork ? [own, own === "community" ? "editor" : "community"] : [own];
}

export function pickFactoryView(available: readonly FactoryView[], requested: string | null | undefined): FactoryView {
  return available.find((view) => view === requested) ?? available[0];
}

// ---------------------------------------------------------------------------
// Piezas y etapas
// ---------------------------------------------------------------------------

export type FactoryPerson = { id: string; name: string; image: string | null };

export interface FactoryTask {
  id: string;
  title: string;
  type: string;
  status: string;
  priority: string;
  dueDate: Date | null;
  scheduledAt: Date | null;
  updatedAt: Date;
  postCopy: string | null;
  coverImageUrl: string | null;
  coverReadyAt: Date | null;
  scriptUrl: string | null;
  /** Comentarios de revisión sin resolver. */
  pendingChanges: number;
  latestChange: string | null;
  /** Publicada hace más de una semana y sin métricas cargadas. */
  needsMetrics: boolean;
  assignedEditorId: string | null;
  assignedCommunityId: string | null;
  client: { id: string; name: string; logo: string | null; color: string | null };
  assignedEditor: FactoryPerson | null;
  assignedCommunity: FactoryPerson | null;
}

export type Stage = "IDEA" | "SCRIPT" | "RECORDED" | "EDITING" | "REVIEW_CLIENT" | "CLIENT_APPROVED" | "PUBLISHED";

/** Los mismos nombres que usan las columnas del tablero. */
export const STAGE_LABELS: Record<Stage, string> = {
  IDEA: "Idea",
  SCRIPT: "Guión",
  RECORDED: "Grabado",
  EDITING: "Editando",
  REVIEW_CLIENT: "Revisión cliente",
  CLIENT_APPROVED: "Aprobado",
  PUBLISHED: "Publicado",
};

const OPEN_STAGES: Stage[] = ["IDEA", "SCRIPT", "RECORDED", "EDITING", "REVIEW_CLIENT", "CLIENT_APPROVED"];

export const OPEN_TASK_STATUSES = [...OPEN_STAGES, "REVIEW_INTERNAL", "APPROVED"];

/** Etapa del tablero; los estados antiguos se leen en su etapa equivalente. */
export function stageOf(status: string): Stage | null {
  if (status === "REVIEW_INTERNAL") return "REVIEW_CLIENT";
  if (status === "APPROVED") return "CLIENT_APPROVED";
  return status in STAGE_LABELS ? (status as Stage) : null;
}

const TYPE_LABELS: Record<string, string> = { REEL: "Reel", FLYER: "Flyer", STORY: "Story" };

export function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

// ---------------------------------------------------------------------------
// Fechas
// ---------------------------------------------------------------------------

type DatedTask = Pick<FactoryTask, "status" | "dueDate" | "scheduledAt">;

/** Fecha que manda en cada etapa: publicación para community, entrega para edición. */
export function stageDate(task: DatedTask): Date | null {
  return isCommunityStage(task.status) ? task.scheduledAt ?? task.dueDate : task.dueDate ?? task.scheduledAt;
}

/** Días hasta la fecha de la etapa: negativo si ya pasó, null si no tiene. */
export function daysLeft(task: DatedTask, now: Date): number | null {
  const date = stageDate(task);
  return date ? calendarDaysBetween(now, date) : null;
}

export function isLate(task: DatedTask, now: Date): boolean {
  const days = daysLeft(task, now);
  return days !== null && days < 0 && countsTowardTeamLateness(task.status);
}

const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const LONG_MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function weekdayName(date: Date): string {
  const { year, month, day } = calendarDay(date);
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

/** "4 dic", con el año solo si no es el actual. */
export function shortDate(date: Date, now: Date): string {
  const { year, month, day } = calendarDay(date);
  return `${day} ${MONTHS[month - 1]}${year === calendarDay(now).year ? "" : ` ${year}`}`;
}

/** "Viernes 4 de diciembre" */
export function longDate(date: Date): string {
  const { month, day } = calendarDay(date);
  return `${weekdayName(date)} ${day} de ${LONG_MONTHS[month - 1]}`;
}

/** Fecha en palabras. Lo atrasado dice cuánto, para no depender solo del color. */
function dayLabel(date: Date | null, now: Date, countsAsLate: boolean): string {
  if (!date) return "Sin fecha";
  const days = calendarDaysBetween(now, date);
  if (days === 0) return "Hoy";
  if (days === 1) return "Mañana";
  if (days > 1 && days < 7) return weekdayName(date);
  if (days < 0 && days >= -14 && countsAsLate) return days === -1 ? "1 día tarde" : `${-days} días tarde`;
  return shortDate(date, now);
}

export function dateLabel(task: DatedTask, now: Date): string {
  return dayLabel(stageDate(task), now, isLate(task, now));
}

/** Entrega de la portada, dos días antes de publicar. */
export function coverDateLabel(task: FactoryTask, now: Date): string {
  return dayLabel(coverDueDate(task), now, true);
}

/** "Se publica mañana", "Se publica el 23 dic". */
export function publishLabel(task: Pick<FactoryTask, "scheduledAt">, now: Date): string {
  const { scheduledAt } = task;
  if (!scheduledAt) return "Sin fecha de publicación";
  const days = calendarDaysBetween(now, scheduledAt);
  if (days < 0) return `Debía publicarse el ${shortDate(scheduledAt, now)}`;
  if (days < 7) return `Se publica ${days > 1 ? `el ${weekdayName(scheduledAt).toLowerCase()}` : days === 1 ? "mañana" : "hoy"}`;
  return `Se publica el ${shortDate(scheduledAt, now)}`;
}

/** Cuánto lleva una pieza sin moverse; se usa mientras espera al cliente. */
export function idleLabel(task: Pick<FactoryTask, "updatedAt">, now: Date): string {
  const days = Math.max(0, calendarDaysBetween(task.updatedAt, now));
  if (days === 0) return "Movida hoy";
  return days === 1 ? "1 día sin cambios" : `${days} días sin cambios`;
}

/** Sin fecha al final; a igual fecha, primero lo más urgente. */
const PRIORITY_ORDER: Record<string, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

export function byStageDate(a: FactoryTask, b: FactoryTask): number {
  const left = stageDate(a)?.getTime() ?? Number.POSITIVE_INFINITY;
  const right = stageDate(b)?.getTime() ?? Number.POSITIVE_INFINITY;
  if (left !== right) return left < right ? -1 : 1;
  return (PRIORITY_ORDER[a.priority] ?? 2) - (PRIORITY_ORDER[b.priority] ?? 2);
}

const byIdleTime = (a: FactoryTask, b: FactoryTask) => a.updatedAt.getTime() - b.updatedAt.getTime();

// ---------------------------------------------------------------------------
// Colas
// ---------------------------------------------------------------------------

export interface QueueGroup {
  id: string;
  label: string;
  /** Qué hay dentro y por qué importa, en una frase. */
  hint: string;
  empty: string;
  tasks: FactoryTask[];
  /** "date" separa por cercanía, "flat" es una sola lista y "idle" muestra el tiempo de espera. */
  order: "date" | "flat" | "idle";
  /** Las filas son portadas pendientes: se ordenan por su entrega y se resuelven pegando la imagen. */
  covers?: boolean;
}

/** Con esta antelación, una pieza sin aprobar pone en riesgo su publicación. */
const RISK_WINDOW_DAYS = 3;

function isAtRisk(task: FactoryTask, now: Date): boolean {
  const stage = stageOf(task.status);
  if (stage !== "RECORDED" && stage !== "EDITING" && stage !== "REVIEW_CLIENT") return false;
  return task.scheduledAt !== null && calendarDaysBetween(now, task.scheduledAt) <= RISK_WINDOW_DAYS;
}

export function buildQueue(view: FactoryView, tasks: readonly FactoryTask[], now: Date): QueueGroup[] {
  const pick = (test: (task: FactoryTask, stage: Stage) => boolean, compare = byStageDate) =>
    tasks
      .filter((task) => {
        const stage = stageOf(task.status);
        return stage !== null && stage !== "PUBLISHED" && test(task, stage);
      })
      .sort(compare);

  const waiting: QueueGroup = {
    id: "waiting",
    label: "En revisión",
    hint: "Esperan respuesta del cliente. Primero las que llevan más tiempo quietas.",
    empty: "Ningún cliente tiene piezas por revisar.",
    order: "idle",
    tasks: pick((_, stage) => stage === "REVIEW_CLIENT", byIdleTime),
  };

  const covers: QueueGroup = {
    id: "covers",
    label: "Portadas",
    hint: "Reels ya grabados. Se entregan 2 días antes de publicar.",
    empty: "No falta ninguna portada.",
    order: "date",
    covers: true,
    tasks: tasks
      .filter(isCoverPending)
      .sort((a, b) => (a.scheduledAt?.getTime() ?? Number.POSITIVE_INFINITY) - (b.scheduledAt?.getTime() ?? Number.POSITIVE_INFINITY) || 0),
  };

  if (view === "editor") {
    const needsFix = (task: FactoryTask, stage: Stage) =>
      task.pendingChanges > 0 && (stage === "EDITING" || stage === "REVIEW_CLIENT");
    return [
      {
        id: "fix",
        label: "Por corregir",
        hint: "Tienen comentarios de revisión sin resolver.",
        empty: "No hay correcciones pendientes.",
        order: "date",
        tasks: pick(needsFix),
      },
      {
        id: "editing",
        label: "Editando",
        hint: "En edición, ordenadas por fecha de entrega.",
        empty: "No tienes piezas en edición.",
        order: "date",
        tasks: pick((task, stage) => stage === "EDITING" && !needsFix(task, stage)),
      },
      {
        id: "ready",
        label: "Por empezar",
        hint: "Ya grabadas y listas para editar.",
        empty: "No hay material grabado esperando edición.",
        order: "date",
        tasks: pick((_, stage) => stage === "RECORDED"),
      },
      { ...waiting, tasks: waiting.tasks.filter((task) => task.pendingChanges === 0) },
      covers,
    ];
  }

  if (view === "community") {
    return [
      {
        id: "publish",
        label: "Por publicar",
        hint: "Aprobadas por el cliente, ordenadas por fecha de publicación.",
        empty: "No hay piezas aprobadas esperando publicación.",
        order: "date",
        tasks: pick((_, stage) => stage === "CLIENT_APPROVED"),
      },
      covers,
      {
        id: "risk",
        label: "En riesgo",
        hint: `Se publican en ${RISK_WINDOW_DAYS} días o menos y aún no están aprobadas.`,
        empty: "Ninguna publicación cercana está en riesgo.",
        order: "date",
        tasks: pick((task) => isAtRisk(task, now), (a, b) => a.scheduledAt!.getTime() - b.scheduledAt!.getTime()),
      },
      waiting,
      {
        id: "plan",
        label: "Por planificar",
        hint: "Ideas y guiones que faltan preparar para grabar.",
        empty: "No hay ideas ni guiones pendientes.",
        order: "date",
        tasks: pick((_, stage) => stage === "IDEA" || stage === "SCRIPT"),
      },
    ];
  }

  return [
    {
      id: "late",
      label: "Atrasadas",
      hint: "Pasó su fecha y el siguiente paso es del equipo.",
      empty: "El equipo no tiene piezas atrasadas.",
      order: "flat",
      tasks: pick((task) => isLate(task, now)),
    },
    covers,
    ...OPEN_STAGES.map((stage): QueueGroup =>
      stage === "REVIEW_CLIENT"
        ? waiting
        : {
            id: stage,
            label: STAGE_LABELS[stage],
            hint: `Piezas en ${STAGE_LABELS[stage].toLowerCase()}, ordenadas por fecha.`,
            empty: `No hay piezas en ${STAGE_LABELS[stage].toLowerCase()}.`,
            order: "date",
            tasks: pick((_, current) => current === stage),
          }),
    {
      id: "metrics",
      label: "Métricas",
      hint: "Publicadas hace más de una semana y aún sin métricas cargadas.",
      empty: "Todas las publicaciones recientes tienen métricas.",
      order: "flat",
      tasks: tasks.filter((task) => task.needsMetrics).sort(byStageDate),
    },
  ];
}

/** La cola se abre donde está la pieza recomendada o, si no hay, en el primer grupo con trabajo. */
export function initialGroup(groups: readonly QueueGroup[], focus: FactoryTask | null = null): string {
  return (groups.find((group) => (focus ? group.tasks.includes(focus) : group.tasks.length > 0)) ?? groups[0]).id;
}

export type DateBucket = { id: string; label: string; tasks: FactoryTask[] };

/** Separa una cola por cercanía. Solo devuelve los tramos que tienen piezas. */
export function bucketByDate(
  tasks: readonly FactoryTask[],
  now: Date,
  dateOf: (task: FactoryTask) => Date | null = stageDate,
): DateBucket[] {
  const buckets: DateBucket[] = [
    { id: "late", label: "Atrasadas", tasks: [] },
    { id: "today", label: "Hoy", tasks: [] },
    { id: "week", label: "Próximos 7 días", tasks: [] },
    { id: "later", label: "Más adelante", tasks: [] },
    { id: "undated", label: "Sin fecha", tasks: [] },
  ];
  const [late, today, week, later, undated] = buckets;
  for (const task of tasks) {
    const date = dateOf(task);
    const days = date && calendarDaysBetween(now, date);
    const bucket = days === null ? undated : days < 0 ? late : days === 0 ? today : days <= 7 ? week : later;
    bucket.tasks.push(task);
  }
  return buckets.filter((bucket) => bucket.tasks.length > 0);
}

/**
 * Lo primero de la persona que edita: lo vencido o que se entrega hoy; si no
 * hay, correcciones, luego lo empezado y luego lo nuevo.
 */
export function pickFocus(groups: readonly QueueGroup[], now: Date): FactoryTask | null {
  const queue = ["fix", "editing", "ready"].flatMap((id) => groups.find((group) => group.id === id)?.tasks ?? []);
  const [due] = queue.filter((task) => (daysLeft(task, now) ?? 1) <= 0).sort(byStageDate);
  return due ?? queue[0] ?? null;
}

const count = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`;

/** Frase de la cabecera: lo que hay que atender, o que no hay nada. */
export function summarizeQueue(view: FactoryView, groups: readonly QueueGroup[], now: Date): string {
  const tasksIn = (id: string) => groups.find((group) => group.id === id)?.tasks ?? [];
  const parts: string[] = [];
  const add = (total: number, one: string, many: string) => {
    if (total > 0) parts.push(count(total, one, many));
  };

  if (view === "editor") {
    const queue = [...tasksIn("fix"), ...tasksIn("editing"), ...tasksIn("ready")];
    add(tasksIn("fix").length, "por corregir", "por corregir");
    add(queue.filter((task) => isLate(task, now)).length, "atrasada", "atrasadas");
    add(queue.filter((task) => daysLeft(task, now) === 0).length, "para hoy", "para hoy");
  } else if (view === "community") {
    const queue = tasksIn("publish");
    add(queue.filter((task) => isLate(task, now)).length, "publicación atrasada", "publicaciones atrasadas");
    add(queue.filter((task) => daysLeft(task, now) === 0).length, "para publicar hoy", "para publicar hoy");
    add(tasksIn("risk").length, "en riesgo", "en riesgo");
  } else {
    add(tasksIn("late").length, "atrasada", "atrasadas");
    add(tasksIn("waiting").length, "en revisión del cliente", "en revisión del cliente");
    add(tasksIn("CLIENT_APPROVED").length, "lista para publicar", "listas para publicar");
  }
  const coversDue = tasksIn("covers").filter((task) => {
    const due = coverDueDate(task);
    return due !== null && calendarDaysBetween(now, due) <= 0;
  });
  add(coversDue.length, "portada por entregar", "portadas por entregar");
  return parts.length > 0 ? parts.join(", ") : "Todo al día";
}

// ---------------------------------------------------------------------------
// Siguiente paso
// ---------------------------------------------------------------------------

export type NextStep = { status: string; label: string; done: string };

/** ¿Puede esta persona mover la pieza a `status`? */
export function canMoveTo(task: FactoryTask, actor: AccessActor, status: string): boolean {
  try {
    assertTaskChanges(actor, task, { status });
    return true;
  } catch {
    return false;
  }
}

/** Avance de un clic, solo si la persona tiene permiso para ese cambio de estado. */
export function nextStep(task: FactoryTask, actor: AccessActor): NextStep | null {
  const stage = stageOf(task.status);
  const step: NextStep | null =
    stage === "RECORDED" ? { status: "EDITING", label: "Empezar", done: "Pasó a edición" }
    : stage === "EDITING" ? { status: "REVIEW_CLIENT", label: "Enviar a revisión", done: "Enviada a revisión del cliente" }
    : stage === "REVIEW_CLIENT" && task.pendingChanges > 0 ? { status: "EDITING", label: "Corregir", done: "Volvió a edición" }
    : stage === "CLIENT_APPROVED" ? { status: "PUBLISHED", label: "Marcar publicada", done: "Marcada como publicada" }
    : null;
  return step && canMoveTo(task, actor, step.status) ? step : null;
}

/** Quién tiene la pieza en su etapa actual. */
export function stageOwner(task: FactoryTask): FactoryPerson | null {
  return isCommunityStage(task.status) ? task.assignedCommunity : task.assignedEditor;
}

// ---------------------------------------------------------------------------
// Semana
// ---------------------------------------------------------------------------

export type WeekDay = { key: string; date: Date; tasks: FactoryTask[] };

export function dayKey(date: Date): string {
  const { year, month, day } = calendarDay(date);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Hoy y los seis días siguientes, con las piezas de cada uno según `dateOf`. */
export function buildWeek(tasks: readonly FactoryTask[], now: Date, dateOf: (task: FactoryTask) => Date | null): WeekDay[] {
  const today = calendarDay(now);
  return Array.from({ length: 7 }, (_, offset) => {
    // Mediodía UTC: el mismo día en Ecuador y nunca una medianoche ambigua.
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + offset, 17));
    const key = dayKey(date);
    return {
      key,
      date,
      tasks: tasks.filter((task) => {
        const value = dateOf(task);
        return value !== null && dayKey(value) === key;
      }),
    };
  });
}

/** Día de Ecuador en que ocurre un rodaje: tiene hora real, no es una fecha suelta. */
export function shootDayKey(startTime: Date): string {
  return dayKey(ecuadorCalendarDate(startTime));
}

const SHOOT_TIME = new Intl.DateTimeFormat("es-EC", {
  timeZone: "America/Guayaquil", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function shootTime(startTime: Date): string {
  return SHOOT_TIME.format(startTime);
}

/** Días del mes en semanas completas de lunes a domingo. */
export function monthGrid({ year, month }: Period): Array<{ key: string; date: Date; inMonth: boolean }> {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const cells = Math.ceil((lead + daysInPeriod({ year, month })) / 7) * 7;
  return Array.from({ length: cells }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1, 1 - lead + index, 17));
    return { key: dayKey(date), date, inMonth: calendarDay(date).month === month };
  });
}

// ---------------------------------------------------------------------------
// Ritmo por cliente
// ---------------------------------------------------------------------------

export interface ClientPaceInput {
  client: FactoryTask["client"];
  plan: { reels: number; flyers: number };
  published: { reels: number; flyers: number };
  /** Piezas abiertas con fecha de publicación este mes. */
  planned: { reels: number; flyers: number };
}

export interface ClientPace {
  client: FactoryTask["client"];
  total: number;
  done: number;
  /** Piezas que deberían estar publicadas hoy a un ritmo constante. */
  expected: number;
  /** Contratadas que ni se publicaron ni tienen fecha. */
  unplanned: number;
  state: "complete" | "onTrack" | "behind";
}

/**
 * Compara lo publicado con lo contratado y con el día del mes. Antes se miraba
 * solo el porcentaje, así que todos los clientes salían "Críticos" el día 1.
 */
export function buildClientPace(rows: readonly ClientPaceInput[], now: Date): ClientPace[] {
  const { year, month, day } = calendarDay(now);
  const elapsed = day / daysInPeriod({ year, month });
  return rows
    .filter(({ plan }) => plan.reels + plan.flyers > 0)
    .map(({ client, plan, published, planned }): ClientPace => {
      const total = plan.reels + plan.flyers;
      // Por tipo: un reel de más no cubre un flyer que falta.
      const reels = Math.min(plan.reels, published.reels);
      const flyers = Math.min(plan.flyers, published.flyers);
      const done = reels + flyers;
      const expected = Math.floor(total * elapsed);
      const unplanned = Math.max(0, plan.reels - reels - planned.reels) + Math.max(0, plan.flyers - flyers - planned.flyers);
      return { client, total, done, expected, unplanned, state: done >= total ? "complete" : done >= expected ? "onTrack" : "behind" };
    })
    .sort((a, b) =>
      (b.expected - b.done) - (a.expected - a.done)
      || a.client.name.localeCompare(b.client.name, "es", { sensitivity: "base" }));
}
