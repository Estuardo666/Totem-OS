"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateTaskCover, type ContentTaskWithClient, type CoverChange, type CoverState } from "@/actions/content-actions";
import { Checkbox } from "@/components/ui/checkbox";
import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/components/ui/use-toast";
import type { AccessActor } from "@/lib/access-policy";
import { canEditCover, coverDueDate, isCoverPending, isCoverReady } from "@/lib/content-cover";
import { shortDate } from "@/lib/content-factory";
import { calendarDaysBetween } from "@/lib/finance-periods";
import { CoverField } from "./cover-field";

/** Portada dentro de la ficha. Se guarda al instante, sin esperar a "Guardar cambios". */
export function TaskCover({ task, actor }: { task: ContentTaskWithClient; actor: AccessActor }) {
  const router = useRouter();
  const { toast } = useToast();
  const checkboxId = useId();
  const [now] = useState(() => new Date());
  const [isPending, startTransition] = useTransition();
  const [cover, setCover] = useState<CoverState>({ coverImageUrl: task.coverImageUrl, coverReadyAt: task.coverReadyAt });
  const canEdit = canEditCover(actor, task);

  const save = async (change: CoverChange): Promise<boolean> => {
    const result = await updateTaskCover(task.id, change);
    if (!result.success || !result.data) {
      toast({ variant: "destructive", title: "No se guardó la portada", description: result.error });
      return false;
    }
    setCover(result.data);
    router.refresh();
    return true;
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
            disabled={isPending}
            onCheckedChange={(checked) => startTransition(async () => { await save({ ready: checked === true }); })}
          />
          Ya está hecha
        </label>
      )}
    </CoverField>
  );
}
