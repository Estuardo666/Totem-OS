"use client";

import { ClientAvatar } from "@/components/shared/client-avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { buildWeek, longDate, shortDate, stageOf, weekdayName, type FactoryTask } from "@/lib/content-factory";
import { calendarDay } from "@/lib/finance-periods";
import { cn } from "@/lib/utils";
import { DayTaskList } from "./factory-day-list";

interface FactoryWeekProps {
  mode: "publish" | "deliver";
  tasks: FactoryTask[];
  now: Date;
  onOpen: (taskId: string) => void;
}

/** Carga de los próximos siete días: huecos sin publicar o días con demasiadas entregas. */
export function FactoryWeek({ mode, tasks, now, onOpen }: FactoryWeekProps) {
  const publishing = mode === "publish";
  const week = publishing
    ? buildWeek(tasks, now, (task) => task.scheduledAt)
    : buildWeek(tasks.filter((task) => ["RECORDED", "EDITING"].includes(task.status)), now, (task) => task.dueDate);
  const total = week.reduce((sum, day) => sum + day.tasks.length, 0);
  const emptyDays = week.filter((day) => day.tasks.length === 0).length;
  const summary = publishing
    ? `${total === 1 ? "1 publicación" : `${total} publicaciones`}${emptyDays > 0 ? `, ${emptyDays === 1 ? "1 día vacío" : `${emptyDays} días vacíos`}` : ""}`
    : total === 1 ? "1 entrega" : `${total} entregas`;

  return (
    <section className="min-w-0 rounded-2xl bg-card p-4 sm:p-5" aria-labelledby="factory-week-title">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="factory-week-title" className="text-base font-semibold">
          {publishing ? "Publicaciones de la semana" : "Entregas de la semana"}
        </h2>
        <p className="text-xs tabular-nums text-muted-foreground">{summary}</p>
      </div>
      <ol className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-7 sm:px-0">
        {week.map((day, index) => {
          const pending = publishing
            ? day.tasks.filter((task) => !["CLIENT_APPROVED", "PUBLISHED"].includes(stageOf(task.status) ?? "")).length
            : 0;
          const cell = (
            <>
              <span className="text-xs text-muted-foreground">{index === 0 ? "Hoy" : weekdayName(day.date).slice(0, 3)}</span>
              <span className="text-base font-semibold tabular-nums">{calendarDay(day.date).day}</span>
              <span className="mt-2 flex h-5 items-center gap-1">
                {day.tasks.slice(0, day.tasks.length > 3 ? 2 : 3).map((task) => (
                  <ClientAvatar key={task.id} {...task.client} size={20} />
                ))}
                {day.tasks.length > 3 && <span className="text-xs font-medium tabular-nums">+{day.tasks.length - 2}</span>}
              </span>
              <span className={cn("mt-1.5 text-xs", pending > 0 ? "font-medium text-amber-800 dark:text-amber-300" : "text-muted-foreground")}>
                {day.tasks.length === 0 ? (publishing ? "Vacío" : "Libre") : pending > 0 ? `${pending} sin aprobar` : publishing ? "Todo listo" : day.tasks.length === 1 ? "1 entrega" : `${day.tasks.length} entregas`}
              </span>
            </>
          );
          const cellClass = cn(
            "flex w-28 shrink-0 flex-col items-start rounded-lg p-3 text-left sm:w-auto",
            index === 0 ? "bg-primary/[0.09]" : "bg-popover dark:bg-muted",
          );
          return (
            <li key={day.key} className="contents">
              {day.tasks.length === 0 ? (
                <div className={cellClass}>{cell}</div>
              ) : (
                <Popover>
                  <PopoverTrigger
                    data-pressable=""
                    aria-label={`${longDate(day.date)}: ${day.tasks.length === 1 ? "1 pieza" : `${day.tasks.length} piezas`}${pending > 0 ? `, ${pending} sin aprobar` : ""}`}
                    className={cn(cellClass, "outline-none hover:bg-primary/[0.14] focus-visible:ring-2 focus-visible:ring-ring")}
                  >
                    {cell}
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-80 rounded-xl border-0 p-3 shadow-xl">
                    <p className="px-2 pb-2 text-sm font-semibold">{index === 0 ? `Hoy, ${shortDate(day.date, now)}` : longDate(day.date)}</p>
                    <DayTaskList tasks={day.tasks} onOpen={onOpen} />
                  </PopoverContent>
                </Popover>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
