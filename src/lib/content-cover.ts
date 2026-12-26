/**
 * Portadas de reels. Nada se crea ni se programa: desde que un reel está grabado,
 * y mientras no tenga imagen ni se marque como hecha, su portada está pendiente.
 * Si cambia la fecha de publicación, su entrega se mueve sola.
 */
import type { AccessActor } from "./access-policy.ts";
import { calendarDaysBetween } from "./finance-periods.ts";

/** Días antes de la publicación en que se entrega la portada. */
export const COVER_LEAD_DAYS = 2;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Antes de grabar no hay material para la portada; publicado, ya salió con ella. */
const COVER_STATUSES = ["RECORDED", "EDITING", "REVIEW_INTERNAL", "REVIEW_CLIENT", "CLIENT_APPROVED", "APPROVED"];

export interface CoverTask {
  type: string;
  status: string;
  scheduledAt: Date | null;
  coverImageUrl: string | null;
  coverReadyAt: Date | null;
}

export function isCoverReady(task: Pick<CoverTask, "coverImageUrl" | "coverReadyAt">): boolean {
  return Boolean(task.coverImageUrl) || task.coverReadyAt !== null;
}

/** ¿Es un reel en una etapa en la que ya se le pide portada? */
export function needsCover(task: Pick<CoverTask, "type" | "status">): boolean {
  return task.type === "REEL" && COVER_STATUSES.includes(task.status);
}

export function isCoverPending(task: CoverTask): boolean {
  return needsCover(task) && !isCoverReady(task);
}

export function coverDueDate(task: Pick<CoverTask, "scheduledAt">): Date | null {
  return task.scheduledAt ? new Date(task.scheduledAt.getTime() - COVER_LEAD_DAYS * DAY_MS) : null;
}

/**
 * Subir o marcar la portada: administración y quien tenga asignado el reel, en
 * cualquier etapa. Los demás campos se bloquean al aprobar, pero la portada
 * suele hacerse justo entonces.
 */
export function canEditCover(
  actor: AccessActor,
  task: { assignedEditorId: string | null; assignedCommunityId: string | null },
): boolean {
  return actor.role === "ADMIN" || (actor.role === "EDITOR" &&
    (task.assignedEditorId === actor.userId || task.assignedCommunityId === actor.userId));
}

// ---------------------------------------------------------------------------
// Aviso diario
// ---------------------------------------------------------------------------

export type CoverReminderReel = CoverTask & { title: string; clientName: string };

export interface CoverReminder {
  title: string;
  message: string;
}

/** Portadas que se nombran en el aviso; las demás se cuentan. */
const NAMED = 3;

/**
 * "Mañana salen 3 reels, falta 1 portada: Promo (Café)". Devuelve null si no
 * falta ninguna para mañana ni toca entregar otra hoy: un aviso sin nada que
 * hacer enseña a ignorarlos.
 */
export function buildCoverReminder(reels: readonly CoverReminderReel[], now: Date): CoverReminder | null {
  const daysToPublish = (reel: CoverReminderReel) => calendarDaysBetween(now, reel.scheduledAt!);
  const dated = reels.filter((reel) => needsCover(reel) && reel.scheduledAt !== null);
  const tomorrow = dated.filter((reel) => daysToPublish(reel) === 1);
  const pending = dated
    .filter((reel) => isCoverPending(reel) && daysToPublish(reel) <= COVER_LEAD_DAYS)
    .sort((a, b) => a.scheduledAt!.getTime() - b.scheduledAt!.getTime());
  if (pending.length === 0) return null;

  const missing = (total: number) => (total === 1 ? "falta 1 portada" : `faltan ${total} portadas`);
  const missingTomorrow = tomorrow.filter(isCoverPending).length;
  const title = missingTomorrow > 0
    ? `Mañana ${tomorrow.length === 1 ? "sale 1 reel" : `salen ${tomorrow.length} reels`}, ${missing(missingTomorrow)}`
    : pending.length === 1 ? "Hoy toca 1 portada" : `Hoy tocan ${pending.length} portadas`;
  const names = pending.slice(0, NAMED).map((reel) => `${reel.title} (${reel.clientName})`).join(", ");
  const rest = pending.length - NAMED;
  return { title, message: rest > 0 ? `${names} y ${rest} más` : names };
}
