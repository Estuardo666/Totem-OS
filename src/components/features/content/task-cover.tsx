"use client";

import { useId, useRef, useState } from "react";
import { updateTaskCover, type ContentTaskWithClient, type CoverChange, type CoverState } from "@/actions/content-actions";
import { Checkbox } from "@/components/ui/checkbox";
import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/components/ui/use-toast";
import type { AccessActor } from "@/lib/access-policy";
import { canEditCover, coverDueDate, isCoverPending, isCoverReady } from "@/lib/content-cover";
import { shortDate } from "@/lib/content-factory";
import { calendarDaysBetween } from "@/lib/finance-periods";
import { isStaleVersionError, STALE_VERSION_MESSAGE } from "@/lib/stale-version";
import { CoverField } from "./cover-field";

interface TaskCoverProps {
  task: ContentTaskWithClient;
  actor: AccessActor;
  /** Avisa de cada cambio visible, para que la lista de detrás coincida con la ficha. */
  onCoverChange?: (taskId: string, cover: CoverState) => void;
}

/** Portada dentro de la ficha. Se ve al instante y se guarda sola, sin "Guardar cambios". */
export function TaskCover({ task, actor, onCoverChange }: TaskCoverProps) {
  const { toast } = useToast();
  const checkboxId = useId();
  const [now] = useState(() => new Date());
  const [cover, setCover] = useState<CoverState>({ coverImageUrl: task.coverImageUrl, coverReadyAt: task.coverReadyAt });
  // Lo último que confirmó el servidor: a eso se vuelve si un cambio falla.
  const confirmed = useRef(cover);
  const lastRequest = useRef(0);
  const canEdit = canEditCover(actor, task);

  const show = (next: CoverState) => {
    setCover(next);
    onCoverChange?.(task.id, next);
  };

  // La acción ya devuelve la página al día (revalidatePath): no se pide otra vez.
  const save = async (change: CoverChange): Promise<boolean> => {
    const request = ++lastRequest.current;
    show("image" in change
      ? { coverImageUrl: change.image, coverReadyAt: null }
      : { ...cover, coverReadyAt: change.ready ? new Date() : null });
    const result = await updateTaskCover(task.id, change).catch((error: unknown) => ({ success: false as const, data: undefined, error: isStaleVersionError(error) ? STALE_VERSION_MESSAGE : undefined }));
    const saved = result.success ? result.data : undefined;
    if (saved) confirmed.current = saved;
    // Si mientras tanto hubo otro cambio, manda el más reciente.
    if (request === lastRequest.current) show(confirmed.current);
    if (saved) return true;
    toast({
      variant: "destructive",
      title: "No se guardó la portada",
      description: result.error ?? "Revisa tu conexión e inténtalo de nuevo.",
    });
    return false;
  };

  const changeImage = async (image: string | null): Promise<boolean> => {
    const previous = cover.coverImageUrl;
    if (!(await save({ image }))) return false;
    toast({
      title: image ? "Portada guardada" : "Portada quitada",
      action: previous || image
        ? <ToastAction altText="Volver a la portada anterior" onClick={() => void save({ image: previous })}>Deshacer</ToastAction>
        : undefined,
    });
    return true;
  };

  const scheduledAt = task.scheduledAt ? new Date(task.scheduledAt) : null;
  const due = coverDueDate({ scheduledAt });
  const pending = isCoverPending({ ...task, ...cover, scheduledAt });
  const isLate = pending && due !== null && calendarDaysBetween(now, due) < 0;
  const hint = isCoverReady(cover) ? "Lista"
    : task.status === "IDEA" || task.status === "SCRIPT" ? "Se pide al pasar a Grabado"
    : !pending ? "Sin imagen"
    : due ? <span className={isLate ? "font-medium text-red-700 dark:text-red-400" : undefined}>{isLate ? "Debía entregarse el" : "Entrega el"} {shortDate(due, now)}</span>
    : "Pendiente. Sin fecha de publicación.";

  return (
    <CoverField image={cover.coverImageUrl} onChange={changeImage} disabled={!canEdit} hint={hint}>
      {!cover.coverImageUrl && canEdit && (
        <label htmlFor={checkboxId} className="-my-2 inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-sm font-medium">
          <Checkbox
            id={checkboxId}
            checked={cover.coverReadyAt !== null}
            onCheckedChange={(checked) => void save({ ready: checked === true })}
          />
          Ya está hecha
        </label>
      )}
    </CoverField>
  );
}
