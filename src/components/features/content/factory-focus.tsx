import { ClientAvatar } from "@/components/shared/client-avatar";
import { Button } from "@/components/ui/button";
import { isLate, nextStep, stageOf, typeLabel, type FactoryTask } from "@/lib/content-factory";
import { DateText, ScriptLink, type FactoryTaskActions } from "./factory-queue";

/** La siguiente pieza de quien edita, con lo que pidió el cliente a la vista. */
export function FactoryFocus({ task, actor, now, onOpen, onAdvance }: Omit<FactoryTaskActions, "onCover"> & { task: FactoryTask | null }) {
  if (!task) {
    return (
      <section className="flex flex-col justify-center rounded-2xl bg-card p-5">
        <h2 className="text-xl font-semibold">Todo entregado</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          No tienes correcciones ni material por editar. Lo próximo llegará cuando se grabe un rodaje.
        </p>
      </section>
    );
  }

  const step = nextStep(task, actor);
  const isNew = stageOf(task.status) === "RECORDED";
  const reason = isLate(task, now) ? "Lo más urgente" : task.pendingChanges > 0 ? "Corrige esto primero" : isNew ? "Empieza con esta" : "Sigue con esta";

  return (
    <section className="flex min-w-0 flex-col rounded-2xl bg-card p-5" aria-labelledby="factory-focus-title">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-muted-foreground">{reason}</p>
        <DateText task={task} now={now} />
      </div>
      <div className="mt-3 flex items-center gap-3">
        <ClientAvatar {...task.client} size={44} />
        <div className="min-w-0">
          <h2 id="factory-focus-title" className="line-clamp-2 text-xl font-semibold leading-tight">{task.title}</h2>
          <p className="truncate text-sm text-muted-foreground">{task.client.name} · {typeLabel(task.type)}</p>
        </div>
      </div>
      {task.latestChange && (
        <blockquote className="mt-4 line-clamp-4 rounded-lg bg-popover p-3 text-sm dark:bg-muted">{task.latestChange}</blockquote>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
        {isNew && step ? (
          <>
            <Button size="sm" className="h-11 sm:h-9" onClick={() => onAdvance(task, step)}>{step.label}</Button>
            <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={() => onOpen(task.id)}>Abrir ficha</Button>
          </>
        ) : (
          <>
            <Button size="sm" className="h-11 sm:h-9" onClick={() => onOpen(task.id)}>
              {task.pendingChanges > 0 ? "Ver comentarios" : "Abrir ficha"}
            </Button>
            {step && <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={() => onAdvance(task, step)}>{step.label}</Button>}
          </>
        )}
        {task.scriptUrl && <ScriptLink url={task.scriptUrl} title={task.title} />}
      </div>
    </section>
  );
}
