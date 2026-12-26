"use client";

import { useRef, useState } from "react";
import { ClientAvatar } from "@/components/shared/client-avatar";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { useToast } from "@/components/ui/use-toast";
import {
  bucketByDate,
  dateLabel,
  daysLeft,
  idleLabel,
  initialGroup,
  isLate,
  nextStep,
  stageOf,
  stageOwner,
  typeLabel,
  type FactoryTask,
  type NextStep,
  type QueueGroup,
} from "@/lib/content-factory";
import type { CoverChange } from "@/actions/content-actions";
import type { AccessActor } from "@/lib/access-policy";
import { coverDueDate, isCoverPending } from "@/lib/content-cover";
import { cn } from "@/lib/utils";
import { CoverRow, useCoverQueue } from "./factory-covers";
import { StageDot, stageLabel } from "./factory-stage";

/** Filas visibles por tramo antes de "Mostrar más". */
const ROWS = 6;

export interface FactoryTaskActions {
  actor: AccessActor;
  now: Date;
  onOpen: (taskId: string) => void;
  onAdvance: (task: FactoryTask, step: NextStep) => void;
  onCover: (task: FactoryTask, change: CoverChange) => Promise<boolean>;
}

interface FactoryQueueProps extends FactoryTaskActions {
  title: string;
  groups: QueueGroup[];
  /** Pieza recomendada: la cola se abre en su grupo. */
  focus?: FactoryTask | null;
  /** Grupo pedido por enlace (`?cola=covers`), por ejemplo desde un aviso. */
  linkedGroup?: string | null;
}

export function FactoryQueue({ title, groups, focus, linkedGroup, ...actions }: FactoryQueueProps) {
  const [selected, setSelected] = useState(() => groups.find(({ id }) => id === linkedGroup)?.id ?? initialGroup(groups, focus));
  const [expanded, setExpanded] = useState<string[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const group = groups.find((item) => item.id === selected) ?? groups[0];
  // Si la etapa se repite en todas las filas, no hace falta escribirla.
  const showStage = new Set(group.tasks.map((task) => stageOf(task.status))).size > 1;
  const sections = group.order === "date"
    ? bucketByDate(group.tasks, actions.now, group.covers ? coverDueDate : undefined)
    : group.tasks.length > 0 ? [{ id: "all", label: "", tasks: group.tasks }] : [];

  // Al salir una fila, la lista recibe el foco para no perder el sitio con teclado.
  const keepFocus = () => {
    if (listRef.current?.contains(document.activeElement)) listRef.current.focus({ preventScroll: true });
  };
  const saveCover: typeof actions.onCover = (task, change) => {
    keepFocus();
    return actions.onCover(task, change);
  };
  const coverQueue = useCoverQueue(group.covers ? group.tasks : [], saveCover);

  return (
    <section className="min-w-0 rounded-2xl bg-card p-4 sm:p-5" aria-labelledby="factory-queue-title">
      <h2 id="factory-queue-title" className="text-xl font-semibold">{title}</h2>
      <Segmented
        label="Filtrar la cola"
        className="mt-3 [&>button]:px-2.5 sm:[&>button]:px-3"
        value={group.id}
        onChange={setSelected}
        options={groups.map(({ id, label, tasks }) => ({ value: id, label, count: tasks.length }))}
      />
      <p className="mt-3 text-sm text-muted-foreground">
        {group.tasks.length > 0 ? group.hint : group.empty}
        {group.covers && group.tasks.length > 0 && (
          <span className="[@media(hover:none)]:hidden"> Copia la imagen, señala su reel y pulsa Ctrl+V.</span>
        )}
      </p>

      <div ref={listRef} tabIndex={-1} className="space-y-5 outline-none" {...(group.covers ? coverQueue.listProps : undefined)}>
        {sections.map((section) => {
          const key = `${group.id}:${section.id}`;
          const visible = expanded.includes(key) ? section.tasks : section.tasks.slice(0, ROWS);
          const hidden = section.tasks.length - visible.length;
          return (
            <div key={key} className="mt-4">
              {section.label && (
                <h3 className="mb-2 flex items-baseline gap-2 text-sm font-semibold">
                  {section.label}
                  <span className="text-xs font-normal tabular-nums text-muted-foreground">{section.tasks.length}</span>
                </h3>
              )}
              <ul className="space-y-2">
                {visible.map((task) => group.covers ? (
                  <CoverRow key={task.id} task={task} queue={coverQueue} {...actions} onCover={saveCover} />
                ) : (
                  <QueueRow
                    key={task.id}
                    task={task}
                    showStage={showStage}
                    idle={group.order === "idle"}
                    {...actions}
                    onAdvance={(current, step) => {
                      keepFocus();
                      actions.onAdvance(current, step);
                    }}
                  />
                ))}
              </ul>
              {hidden > 0 && (
                <Button variant="ghost" size="sm" className="mt-2" onClick={() => setExpanded((keys) => [...keys, key])}>
                  Mostrar {hidden} más
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function QueueRow({ task, showStage, idle, actor, now, onOpen, onAdvance }: Omit<FactoryTaskActions, "onCover"> & {
  task: FactoryTask;
  showStage: boolean;
  idle: boolean;
}) {
  const stage = stageOf(task.status);
  const step = nextStep(task, actor);
  const isAdmin = actor.role === "ADMIN";
  const owner = stageOwner(task);
  const approved = stage === "CLIENT_APPROVED";

  return (
    <li className="relative rounded-lg bg-popover p-3 dark:bg-muted transition-colors duration-260 has-[[data-row]:hover]:bg-primary/[0.06] sm:flex sm:items-center sm:gap-3">
      <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
        <ClientAvatar {...task.client} size={36} />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            data-row=""
            onClick={() => onOpen(task.id)}
            className="line-clamp-2 max-w-full text-left text-sm font-medium outline-none sm:line-clamp-1 after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            {task.title}
          </button>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span className="truncate">{task.client.name}</span>
            <span aria-hidden>·</span>
            <span>{typeLabel(task.type)}</span>
            {showStage && (
              <>
                <span aria-hidden>·</span>
                <span className="inline-flex items-center gap-1"><StageDot status={task.status} />{stageLabel(task.status)}</span>
              </>
            )}
            {isAdmin && stage !== "PUBLISHED" && (
              <>
                <span aria-hidden>·</span>
                <span>{owner?.name ?? "Sin asignar"}</span>
              </>
            )}
          </p>
          {task.latestChange && (stage === "EDITING" || stage === "REVIEW_CLIENT") && (
            <p className="mt-1.5 line-clamp-2 text-xs text-foreground">
              <span className="font-medium">
                {task.pendingChanges === 1 ? "1 comentario" : `${task.pendingChanges} comentarios`}:
              </span>{" "}
              {task.latestChange}
            </p>
          )}
        </div>
      </div>

      <div className="mt-2 flex items-center justify-between gap-3 pl-12 sm:mt-0 sm:shrink-0 sm:pl-0">
        <DateText task={task} now={now} idle={idle} />
        <div className="relative z-10 flex items-center gap-2">
          {approved && isCoverPending(task) && <MissingTag>Falta portada</MissingTag>}
          {approved && (task.postCopy?.trim() ? <CopyButton text={task.postCopy} /> : <MissingTag>Falta copy</MissingTag>)}
          {stage === "RECORDED" && task.scriptUrl && <ScriptLink url={task.scriptUrl} title={task.title} />}
          {step && (
            <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={() => onAdvance(task, step)} aria-label={`${step.label}: ${task.title}`}>
              {step.label}
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}

function MissingTag({ children }: { children: React.ReactNode }) {
  return (
    <span className="whitespace-nowrap rounded-sm bg-amber-500/15 px-2 py-1 text-xs font-medium text-amber-800 dark:text-amber-300">
      {children}
    </span>
  );
}

export function DateText({ task, now, idle = false }: { task: FactoryTask; now: Date; idle?: boolean }) {
  const late = !idle && isLate(task, now);
  const today = !idle && daysLeft(task, now) === 0;
  return (
    <span
      className={cn(
        "whitespace-nowrap text-xs tabular-nums",
        late ? "font-medium text-red-700 dark:text-red-400" : today ? "font-medium text-foreground" : "text-muted-foreground",
      )}
    >
      {idle ? idleLabel(task, now) : dateLabel(task, now)}
    </span>
  );
}

export function ScriptLink({ url, title }: { url: string; title: string }) {
  return (
    <Button asChild variant="ghost" size="sm" className="h-11 sm:h-9">
      <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Ver guión: ${title}`}>Guión</a>
    </Button>
  );
}

function CopyButton({ text }: { text: string }) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast({ variant: "destructive", title: "No se pudo copiar", description: "Abre la tarea y copia el texto desde ahí." });
    }
  };

  return (
    <Button variant="outline" size="sm" className="h-11 min-w-[7.25rem] sm:h-9" onClick={copy}>
      <span aria-live="polite">{copied ? "Copiado" : "Copiar copy"}</span>
    </Button>
  );
}
