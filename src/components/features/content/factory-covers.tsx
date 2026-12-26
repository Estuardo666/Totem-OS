"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { ClientAvatar } from "@/components/shared/client-avatar";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import type { CoverChange } from "@/actions/content-actions";
import { canEditCover, coverDueDate } from "@/lib/content-cover";
import { COVER_ACCEPT, imageFrom, isTextField, readClipboardImage } from "@/lib/cover-clipboard";
import { coverDateLabel, publishLabel, type FactoryTask } from "@/lib/content-factory";
import { calendarDaysBetween } from "@/lib/finance-periods";
import { cn } from "@/lib/utils";
import type { FactoryTaskActions } from "./factory-queue";
import { useCoverUpload } from "./use-cover-upload";

const rowId = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>("[data-cover-row]")?.dataset.coverRow ?? null : null;

/**
 * Pegar portadas desde la lista. Ctrl+V va al último reel señalado, con el
 * cursor o con el teclado, y ese reel se ve resaltado antes de pegar.
 */
export function useCoverQueue(
  tasks: readonly FactoryTask[],
  onCover: (task: FactoryTask, change: CoverChange) => Promise<boolean>,
) {
  const { toast } = useToast();
  const upload = useCoverUpload();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [uploadingIds, setUploadingIds] = useState<string[]>([]);

  const save = async (taskId: string, file: File) => {
    const task = tasks.find((item) => item.id === taskId);
    if (!task || uploadingIds.includes(taskId)) return;
    setUploadingIds((ids) => [...ids, taskId]);
    const image = await upload(file);
    if (image) await onCover(task, { image });
    setUploadingIds((ids) => ids.filter((id) => id !== taskId));
  };

  const paste = async (taskId: string) => {
    try {
      const file = await readClipboardImage();
      if (file) return void await save(taskId, file);
      toast({ title: "No hay una imagen copiada", description: "Copia la imagen y vuelve a pulsar Pegar." });
    } catch {
      toast({ variant: "destructive", title: "El navegador no dejó pegar", description: "Usa Ctrl+V o sube la imagen." });
    }
  };

  const latest = useRef({ activeId, save });
  useEffect(() => {
    latest.current = { activeId, save };
  });
  const isEnabled = tasks.length > 0;
  useEffect(() => {
    if (!isEnabled) return;
    const onPaste = (event: ClipboardEvent) => {
      const file = imageFrom(event.clipboardData);
      const target = latest.current.activeId;
      // Con una ficha abierta, lo pegado es de la ficha.
      if (event.defaultPrevented || !file || !target || isTextField(event.target) || document.querySelector("[role=dialog]")) return;
      event.preventDefault();
      void latest.current.save(target, file);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [isEnabled]);

  return {
    activeId,
    uploadingIds,
    paste,
    save,
    listProps: {
      onPointerOver: (event: React.PointerEvent) => {
        if (event.pointerType === "mouse") setActiveId(rowId(event.target));
      },
      onPointerLeave: () => setActiveId(null),
      onFocus: (event: React.FocusEvent) => setActiveId(rowId(event.target)),
      onDragOver: (event: React.DragEvent) => {
        const id = rowId(event.target);
        if (!id || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setActiveId(id);
      },
      onDrop: (event: React.DragEvent) => {
        const id = rowId(event.target);
        const file = imageFrom(event.dataTransfer);
        if (!id || !file) return;
        event.preventDefault();
        void save(id, file);
      },
    },
  };
}

export type CoverQueue = ReturnType<typeof useCoverQueue>;

export function CoverRow({ task, queue, actor, now, onOpen, onCover }: Omit<FactoryTaskActions, "onAdvance"> & {
  task: FactoryTask;
  queue: CoverQueue;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const isUploading = queue.uploadingIds.includes(task.id);
  const isActive = queue.activeId === task.id;
  const due = coverDueDate(task);
  const days = due && calendarDaysBetween(now, due);
  const buttonClass = "h-11 px-3 sm:h-9";

  return (
    <li
      data-cover-row={task.id}
      aria-busy={isUploading}
      className={cn(
        "relative rounded-lg p-3 transition-colors duration-200 sm:flex sm:items-center sm:gap-3",
        isActive ? "bg-primary/[0.09]" : "bg-popover dark:bg-muted",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <ClientAvatar {...task.client} size={36} />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => onOpen(task.id)}
            className="line-clamp-2 max-w-full text-left text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring sm:line-clamp-1"
          >
            {task.title}
          </button>
          <p className="mt-0.5 text-xs text-muted-foreground sm:truncate">{task.client.name} · {publishLabel(task, now)}</p>
        </div>
        <span
          className={cn(
            "shrink-0 text-xs tabular-nums",
            days !== null && days < 0 ? "font-medium text-red-700 dark:text-red-400" : days === 0 ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          {coverDateLabel(task, now)}
        </span>
      </div>

      {canEditCover(actor, task) && (
        <div className="relative z-10 mt-3 grid grid-cols-3 gap-2 sm:mt-0 sm:flex sm:shrink-0">
          <Button variant="outline" size="sm" className={buttonClass} disabled={isUploading} onClick={() => void queue.paste(task.id)} aria-label={`Pegar portada: ${task.title}`}>
            {isUploading ? <><Loader2 className="animate-spin" />Subiendo</> : "Pegar"}
          </Button>
          <Button variant="ghost" size="sm" className={buttonClass} disabled={isUploading} onClick={() => fileRef.current?.click()} aria-label={`Subir portada: ${task.title}`}>Subir</Button>
          <Button variant="ghost" size="sm" className={buttonClass} disabled={isUploading} onClick={() => void onCover(task, { ready: true })} aria-label={`Marcar portada como hecha: ${task.title}`}>Hecha</Button>
          <input
            ref={fileRef}
            type="file"
            accept={COVER_ACCEPT}
            className="hidden"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void queue.save(task.id, file);
            }}
          />
        </div>
      )}
    </li>
  );
}
