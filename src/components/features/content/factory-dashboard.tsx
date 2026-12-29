"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { getTaskDetail, updateTaskCover, updateTaskStatus, type ContentTaskWithClient, type CoverChange } from "@/actions/content-actions";
import type { DashboardData } from "@/actions/dashboard-actions";
import { getUsers } from "@/actions/user.actions";
import type { CurrentMonthTaskSummary } from "@/actions/dashboard-task-actions";
import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/components/ui/use-toast";
import type { AccessActor } from "@/lib/access-policy";
import { buildQueue, canMoveTo, pickFocus, type FactoryTask, type FactoryView, type NextStep } from "@/lib/content-factory";
import { isStaleVersionError, STALE_VERSION_MESSAGE } from "@/lib/stale-version";
import type { User } from "@prisma/client";
import { FactoryCalendar } from "./factory-calendar";
import { FactoryClientPace } from "./factory-client-pace";
import { FactoryFocus } from "./factory-focus";
import { FactoryMonthSummary } from "./factory-month-summary";
import { FactoryQueue } from "./factory-queue";
import { FactoryWeek } from "./factory-week";
import { NextShootWidget } from "./NextShootWidget";

// La ficha pesa mucho más que el dashboard: se descarga aparte, cuando ya se ve todo.
const loadTaskSheet = () => import("./task-sheet").then((module) => module.TaskSheet);
const TaskSheet = dynamic(loadTaskSheet, { ssr: false });

const QUEUE_TITLES: Record<FactoryView, string> = {
  general: "Producción",
  community: "Mi cola",
  editor: "Mi cola",
};

interface FactoryDashboardProps {
  data: DashboardData;
  actor: AccessActor;
  clients: Array<{ id: string; name: string; logo?: string | null; color?: string | null }>;
  monthSummary: CurrentMonthTaskSummary | null;
}

export function FactoryDashboard({ data, actor, clients, monthSummary }: FactoryDashboardProps) {
  const { view, now, clientPace, nextShoots, calendar } = data;
  const { toast } = useToast();
  const linkedGroup = useSearchParams().get("cola");
  const [tasks, setTasks] = useState(data.tasks);
  useEffect(() => setTasks(data.tasks), [data.tasks]);
  const groups = useMemo(() => buildQueue(view, tasks, now), [view, tasks, now]);
  const focus = view === "editor" ? pickFocus(groups, now) : null;

  const [openTask, setOpenTask] = useState<ContentTaskWithClient | null>(null);
  const [isLoadingTask, setIsLoadingTask] = useState(false);
  const [users, setUsers] = useState<User[]>([]);
  const isSheetOpen = Boolean(openTask) || isLoadingTask;
  // Se monta con la primera ficha y ahí sigue, para que pueda animar su cierre.
  const [hasSheet, setHasSheet] = useState(false);
  const lastRequest = useRef("");
  useEffect(() => {
    const timer = setTimeout(() => void loadTaskSheet().catch(() => undefined), 1000);
    return () => clearTimeout(timer);
  }, []);

  const open = async (taskId: string) => {
    lastRequest.current = taskId;
    // La ficha se abre ya; sus datos la completan al llegar.
    setOpenTask(null);
    setIsLoadingTask(true);
    setHasSheet(true);
    const detail = await getTaskDetail(taskId).catch((error: unknown) => ({ success: false as const, data: undefined, error: isStaleVersionError(error) ? STALE_VERSION_MESSAGE : undefined }));
    // Si se cerró o ya se pidió otra ficha, esta respuesta llega tarde.
    if (lastRequest.current !== taskId) return;
    setIsLoadingTask(false);
    if (!detail.success || !detail.data) {
      toast({ variant: "destructive", title: "No se pudo abrir la tarea", description: detail.error ?? "Revisa tu conexión e inténtalo de nuevo." });
      return;
    }
    setOpenTask(detail.data);
    // Las acciones van en fila: el equipo se pide después para no retrasar la ficha,
    // y solo lo usa quien puede cambiar los responsables.
    if (users.length > 0 || actor.role !== "ADMIN") return;
    const directory = await getUsers().catch(() => null);
    if (directory?.success && directory.data) setUsers(directory.data);
  };

  const closeTask = () => {
    lastRequest.current = "";
    setIsLoadingTask(false);
    setOpenTask(null);
  };

  // Mientras llega el equipo, los responsables de la tarea ya se ven con su nombre.
  const sheetUsers = users.length > 0 ? users
    : [openTask?.assignedEditor, openTask?.assignedCommunity].filter((person, index, all) => person && all.findIndex((other) => other?.id === person.id) === index) as User[];

  const move = async (task: FactoryTask, status: string): Promise<boolean> => {
    const setStatus = (value: string) =>
      setTasks((current) => current.map((item) => (item.id === task.id ? { ...item, status: value } : item)));
    setStatus(status);
    try {
      const result = await updateTaskStatus(task.id, status);
      if (result.success) return true;
      throw new Error(result.error);
    } catch (error) {
      setStatus(task.status);
      toast({
        variant: "destructive",
        title: "No se guardó el cambio",
        description: isStaleVersionError(error) ? STALE_VERSION_MESSAGE : error instanceof Error && error.message ? error.message : "Revisa tu conexión e inténtalo de nuevo.",
      });
      return false;
    }
  };

  const advance = async (task: FactoryTask, step: NextStep) => {
    if (!(await move(task, step.status))) return;
    const moved = { ...task, status: step.status };
    toast({
      title: step.done,
      description: task.title,
      action: canMoveTo(moved, actor, task.status)
        ? <ToastAction altText="Deshacer el cambio" onClick={() => void move(moved, task.status)}>Deshacer</ToastAction>
        : undefined,
    });
  };

  const saveCover = async (task: FactoryTask, change: CoverChange): Promise<boolean> => {
    const setCover = (cover: Pick<FactoryTask, "coverImageUrl" | "coverReadyAt">) =>
      setTasks((current) => current.map((item) => (item.id === task.id ? { ...item, ...cover } : item)));
    const previous = { coverImageUrl: task.coverImageUrl, coverReadyAt: task.coverReadyAt };
    setCover("image" in change
      ? { coverImageUrl: change.image, coverReadyAt: null }
      : { ...previous, coverReadyAt: change.ready ? new Date() : null });
    const result = await updateTaskCover(task.id, change).catch((error: unknown) => ({ success: false as const, data: undefined, error: isStaleVersionError(error) ? STALE_VERSION_MESSAGE : undefined }));
    if (!result.success) {
      setCover(previous);
      toast({
        variant: "destructive",
        title: "No se guardó la portada",
        description: result.error ?? "Revisa tu conexión e inténtalo de nuevo.",
      });
      return false;
    }
    const isUndo = "image" in change ? change.image === null : !change.ready;
    if (!isUndo) {
      toast({
        title: "image" in change ? "Portada guardada" : "Portada marcada como hecha",
        description: task.title,
        action: (
          <ToastAction altText="Dejar la portada pendiente" onClick={() => void saveCover(task, "image" in change ? { image: null } : { ready: false })}>
            Deshacer
          </ToastAction>
        ),
      });
    }
    return true;
  };

  const actions = { actor, now, onOpen: (taskId: string) => void open(taskId), onAdvance: (task: FactoryTask, step: NextStep) => void advance(task, step), onCover: saveCover };

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6">
      {view === "editor" && (
        <div className="grid gap-6 lg:grid-cols-5">
          <div className="grid min-w-0 lg:col-span-2"><FactoryFocus task={focus} {...actions} /></div>
          <div className="grid min-w-0 lg:col-span-3"><FactoryWeek mode="deliver" tasks={tasks} now={now} onOpen={actions.onOpen} /></div>
        </div>
      )}
      {view === "community" && <FactoryWeek mode="publish" tasks={tasks} now={now} onOpen={actions.onOpen} />}
      {view === "general" && monthSummary && <FactoryMonthSummary summary={monthSummary} now={now} />}

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <FactoryQueue title={QUEUE_TITLES[view]} groups={groups} focus={focus} linkedGroup={linkedGroup} {...actions} />
        </div>
        <div className="min-w-0 space-y-6">
          <NextShootWidget shoots={nextShoots} />
          <FactoryClientPace rows={clientPace} />
        </div>
      </div>

      <FactoryCalendar view={view} calendar={calendar} now={now} onOpen={actions.onOpen} />

      {hasSheet && (
        <TaskSheet
          task={openTask}
          loading={isLoadingTask}
          open={isSheetOpen}
          onOpenChange={(isOpen) => { if (!isOpen) closeTask(); }}
          onCoverChange={(taskId, cover) =>
            setTasks((current) => current.map((item) => (item.id === taskId ? { ...item, ...cover } : item)))}
          users={sheetUsers}
          clients={clients}
        />
      )}
    </div>
  );
}
