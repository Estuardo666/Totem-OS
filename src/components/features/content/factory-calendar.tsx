"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { CalendarTask, DashboardData, FactoryShoot } from "@/actions/dashboard-actions";
import { ClientAvatar } from "@/components/shared/client-avatar";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { dayKey, longDate, monthGrid, shootDayKey, shootTime, STAGE_LABELS, stageOf, type FactoryView, type Stage } from "@/lib/content-factory";
import { calendarDay, comparePeriods, currentPeriod, periodKey, periodLabel, shiftPeriod, type Period } from "@/lib/finance-periods";
import { cn } from "@/lib/utils";
import { DayTaskList } from "./factory-day-list";
import { StageDot, stageLabel } from "./factory-stage";

/** Líneas por día en escritorio; el resto se abre con "+N más". */
const MAX_LINES = 3;
const WEEKDAYS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

type Day = { key: string; date: Date; inMonth: boolean; tasks: CalendarTask[]; shoots: FactoryShoot[] };

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

interface FactoryCalendarProps {
  view: FactoryView;
  calendar: DashboardData["calendar"];
  now: Date;
  onOpen: (taskId: string) => void;
}

export function FactoryCalendar({ view, calendar, now, onOpen }: FactoryCalendarProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [period, setPeriod] = useOptimistic(calendar.period);
  const today = currentPeriod(now);
  const todayKey = dayKey(now);

  const go = (next: Period) => {
    const params = new URLSearchParams(searchParams.toString());
    if (comparePeriods(next, today) === 0) params.delete("mes");
    else params.set("mes", periodKey(next));
    const query = params.toString();
    // El mes vive en la URL: el servidor trae los datos de ese mes y no solo del actual.
    startTransition(() => {
      setPeriod(next);
      router.push(query ? `/content/dashboard?${query}` : "/content/dashboard", { scroll: false });
    });
  };

  const tasksByDay = groupBy(calendar.tasks, (task) => dayKey(task.date));
  const shootsByDay = groupBy(calendar.shoots, (shoot) => shootDayKey(shoot.startTime));
  const days: Day[] = monthGrid(period).map((cell) => ({
    ...cell,
    tasks: cell.inMonth ? tasksByDay.get(cell.key) ?? [] : [],
    shoots: cell.inMonth ? shootsByDay.get(cell.key) ?? [] : [],
  }));

  const present = new Set(calendar.tasks.map((task) => stageOf(task.status)));
  const stages = (Object.keys(STAGE_LABELS) as Stage[]).filter((stage) => present.has(stage));

  const [picked, setPicked] = useState<string | null>(null);
  const month = days.filter((day) => day.inMonth);
  const selected = month.find((day) => day.key === picked)
    ?? month.find((day) => day.key === todayKey)
    ?? month.find((day) => day.tasks.length + day.shoots.length > 0)
    ?? month[0];

  return (
    <section className="rounded-2xl bg-card p-4 sm:p-5" aria-labelledby="factory-calendar-title" aria-busy={isPending}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="factory-calendar-title" className="text-xl font-semibold">
            {view === "editor" ? "Calendario de entregas" : "Calendario de publicación"}
          </h2>
          <p className="text-sm text-muted-foreground first-letter:uppercase" aria-live="polite">{periodLabel(period)}</p>
        </div>
        <div className="flex items-center gap-1">
          {comparePeriods(period, today) !== 0 && (
            <Button variant="ghost" size="sm" onClick={() => go(today)}>Hoy</Button>
          )}
          <Button variant="outline" size="icon" onClick={() => go(shiftPeriod(period, -1))} aria-label="Mes anterior">
            <ChevronLeft />
          </Button>
          <Button variant="outline" size="icon" onClick={() => go(shiftPeriod(period, 1))} aria-label="Mes siguiente">
            <ChevronRight />
          </Button>
        </div>
      </div>

      <div className={cn("mt-4 transition-opacity duration-200", isPending && "opacity-50")}>
        <div className="grid grid-cols-7 gap-1 pb-1.5 text-center text-xs text-muted-foreground md:px-2 md:text-left" aria-hidden>
          {WEEKDAYS.map((label) => <span key={label}>{label}</span>)}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {days.map((day) => (
            <DayCell
              key={day.key}
              day={day}
              isToday={day.key === todayKey}
              isSelected={day.key === selected.key}
              onSelect={() => setPicked(day.key)}
              onOpen={onOpen}
            />
          ))}
        </div>
      </div>

      {(stages.length > 0 || calendar.shoots.length > 0) && (
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Significado de los colores">
          {calendar.shoots.length > 0 && <li className="flex items-center gap-1.5"><ShootMark />Rodaje</li>}
          {stages.map((stage) => <li key={stage} className="flex items-center gap-1.5"><StageDot status={stage} />{STAGE_LABELS[stage]}</li>)}
        </ul>
      )}

      {/* En el teléfono el mes muestra puntos y el día elegido se lee aquí. */}
      <div className="mt-4 rounded-lg bg-popover p-3 dark:bg-muted md:hidden" aria-live="polite">
        <h3 className="px-2 pb-1 text-sm font-semibold">{longDate(selected.date)}</h3>
        {selected.tasks.length + selected.shoots.length > 0
          ? <DayTaskList tasks={selected.tasks} shoots={selected.shoots} onOpen={onOpen} />
          : <p className="px-2 text-sm text-muted-foreground">Sin rodajes ni piezas.</p>}
      </div>
    </section>
  );
}

function DayCell({ day, isToday, isSelected, onSelect, onOpen }: {
  day: Day;
  isToday: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onOpen: (taskId: string) => void;
}) {
  const number = calendarDay(day.date).day;
  if (!day.inMonth) {
    return <div className="p-1.5 text-center text-xs tabular-nums text-muted-foreground/50 md:p-2 md:text-left">{number}</div>;
  }

  const total = day.shoots.length + day.tasks.length;
  // Con una sola de más, se muestra: "+1 más" ocuparía la misma línea.
  const lines = total > MAX_LINES + 1 ? MAX_LINES : total;
  const shoots = day.shoots.slice(0, lines);
  const tasks = day.tasks.slice(0, lines - shoots.length);

  return (
    <div className={cn("relative min-w-0 rounded-md p-1.5 md:min-h-28 md:p-2", isToday ? "bg-primary/[0.09]" : "bg-popover dark:bg-muted", isSelected && "max-md:ring-2 max-md:ring-primary/40")}>
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={isSelected}
        aria-label={`${longDate(day.date)}: ${total === 0 ? "sin actividad" : total === 1 ? "1 elemento" : `${total} elementos`}`}
        className="flex min-h-9 w-full flex-col items-center gap-1 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring md:hidden"
      >
        <span className={cn("text-xs tabular-nums", isToday && "font-semibold")}>{number}</span>
        <span className="flex h-2 gap-0.5">
          {day.shoots.slice(0, 1).map((shoot) => <ShootMark key={shoot.id} />)}
          {day.tasks.slice(0, 3 - Math.min(1, day.shoots.length)).map((task) => <StageDot key={task.id} status={task.status} className="size-1.5" />)}
        </span>
      </button>

      <div className="hidden md:block">
        <span className={cn("text-xs tabular-nums", isToday ? "font-semibold" : "text-muted-foreground")}>
          {isToday ? `Hoy ${number}` : number}
        </span>
        <div className="mt-1 space-y-0.5">
          {shoots.map((shoot) => (
            <p key={shoot.id} title={`${shoot.title} (${shoot.client.name})`} className="flex items-center gap-1.5 px-1 py-0.5 text-xs font-medium">
              <ShootMark />
              <span className="truncate">{shootTime(shoot.startTime)} Rodaje {shoot.client.name}</span>
            </p>
          ))}
          {tasks.map((task) => (
            <button
              key={task.id}
              type="button"
              onClick={() => onOpen(task.id)}
              title={`${task.title} (${task.client.name}, ${stageLabel(task.status)})`}
              className="flex w-full min-w-0 items-center gap-1.5 rounded-xs px-1 py-0.5 text-left text-xs outline-none transition-colors hover:bg-primary/[0.12] focus-visible:ring-2 focus-visible:ring-ring"
            >
              <StageDot status={task.status} />
              <ClientAvatar {...task.client} size={16} />
              <span className="truncate">{task.title}</span>
              <span className="sr-only">, {task.client.name}, {stageLabel(task.status)}</span>
            </button>
          ))}
          {total > lines && (
            <Popover>
              <PopoverTrigger className="rounded-xs px-1 py-0.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                +{total - lines} más
                <span className="sr-only"> el {longDate(day.date)}</span>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80 rounded-xl border-0 p-3 shadow-xl">
                <p className="px-2 pb-2 text-sm font-semibold">{longDate(day.date)}</p>
                <DayTaskList tasks={day.tasks} shoots={day.shoots} onOpen={onOpen} />
              </PopoverContent>
            </Popover>
          )}
        </div>
      </div>
    </div>
  );
}

/** Cuadrado para rodajes, punto para piezas: se distinguen sin depender del color. */
function ShootMark() {
  return <span aria-hidden className="size-2 shrink-0 rounded-[2px] bg-foreground" />;
}
