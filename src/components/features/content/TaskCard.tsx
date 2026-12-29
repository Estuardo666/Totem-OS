"use client";

import { memo } from "react";
import { useSession } from "next-auth/react";
import { resolveRoleCode } from "@/lib/roles";
import { canEditAssignedTask } from "@/lib/access-policy";
import { isCoverPending } from "@/lib/content-cover";
import { countsTowardTeamLateness } from "@/lib/content-task-lateness";

import { format, isBefore, isThisYear, isToday, startOfDay } from "date-fns";
import { Video, Image as ImageIconLucide, Camera, ImageIcon, CheckCircle2, AlertCircle, CalendarDays } from "lucide-react";
import {
  Draggable,
  DraggableProvided,
  DraggableStateSnapshot,
} from "@hello-pangea/dnd";
import type { ContentTaskWithClient } from "@/actions/content-actions";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ContentCardContextMenu } from "./content-card-context-menu";
import { ClientAvatar } from "@/components/shared/client-avatar";

function getUserInitials(name: string | null | undefined) {
  if (!name) return "?";
  return name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

// Función para obtener el icono según el tipo
function getTypeIcon(type: string) {
  switch (type) {
    case "REEL":
      return <Video className="h-4 w-4" />;
    case "STORY":
      return <Camera className="h-4 w-4" />;
    case "FLYER":
      return <ImageIconLucide className="h-4 w-4" />;
    default:
      return null;
  }
}

// Función para obtener el label del tipo
function getTypeLabel(type: string) {
  switch (type) {
    case "REEL":
      return "Reel";
    case "STORY":
      return "Story";
    case "FLYER":
      return "Flyer";
    default:
      return type;
  }
}

interface TaskCardProps {
  task: ContentTaskWithClient;
  index: number;
  onCardClick: (task: ContentTaskWithClient) => void;
  optimisticPublish: (taskId: string) => Promise<void>;
  onPromoteTask?: (taskId: string) => Promise<void>;
  onOptimisticStatusChange?: (taskId: string, newStatus: import("@/types").ContentTaskStatus) => Promise<void>;
  isCompactView?: boolean;
  clients?: Array<{ id: string; name: string; logo?: string | null }>;
}

const NO_CLIENTS: NonNullable<TaskCardProps["clients"]> = [];

export const TaskCard = memo(function TaskCard({ task, index, onCardClick, onOptimisticStatusChange, isCompactView = false, clients = NO_CLIENTS }: TaskCardProps) {
  const assignees = (task.status === "IDEA" || task.status === "SCRIPT"
    ? [task.assignedCommunity]
    : [task.assignedCommunity, task.assignedEditor]
  ).filter(
    (assignee): assignee is NonNullable<typeof task.assignedCommunity> => Boolean(assignee)
  );
  const displayDate = task.status === "PUBLISHED" ? task.publishedAt : task.scheduledAt ?? task.dueDate;
  const showDateRow = !isCompactView && task.status !== "IDEA";
  const isOverdue = Boolean(
    displayDate &&
    // En Revisión Cliente la fecha depende del cliente: no se marca como atrasada.
    countsTowardTeamLateness(task.status) &&
    isBefore(new Date(displayDate), startOfDay(new Date()))
  );

  // Para TODAS las tareas: Envolver en Draggable
  const { data: session } = useSession();
  const isDragDisabled = !canEditAssignedTask({ userId: session?.user?.id ?? "", role: resolveRoleCode(session?.user) ?? "USER" }, task);

  return (
    <Draggable draggableId={task.id} index={index} isDragDisabled={isDragDisabled}>
      {(provided: DraggableProvided, snapshot: DraggableStateSnapshot) => (
        // Contenedor raíz del Draggable (sin animación)
        <div
          ref={provided.innerRef}
          {...provided.draggableProps}
          {...provided.dragHandleProps}
          data-task-id={task.id}
          className={`${snapshot.isDragging ? "z-50" : ""}`}
          style={{
            ...provided.draggableProps.style,
          }}
        >
          {/* Contenedor hijo con animación de desaparición fantasma + fade al cambiar vista */}
          <div
            className={`
              ${snapshot.isDragging 
                ? "transition-none duration-0" 
                : "transition-all duration-500 ease-standard"}
              opacity-100 scale-100 translate-y-0 blur-0
              animate-fade-in-view
            `}
          >
            <ContentCardContextMenu
              task={task}
              clients={clients}
              onEdit={() => onCardClick(task)}
              onOptimisticStatusChange={onOptimisticStatusChange}
            >
              <Card
                className={`relative max-w-full overflow-hidden rounded-lg bg-popover shadow-[0_1px_2px_rgba(16,16,20,0.06)] transition-[box-shadow,transform] duration-200 ${
                  snapshot.isDragging
                    ? "cursor-grabbing shadow-lg ring-2 ring-primary z-50 scale-[1.02] opacity-95"
                    : "cursor-grab"
                } ${
                  task.status === "REVIEW_CLIENT" || task.status === "APPROVED" || task.status === "CLIENT_APPROVED"
                    ? "bg-emerald-50/50 dark:bg-emerald-950/20 ring-1 ring-emerald-200 dark:ring-emerald-800"
                    : ""
                } ${
                  task.status === "PUBLISHED" 
                    ? "bg-emerald-50/50 dark:bg-emerald-950/20" 
                    : ""
                }`}
                onClick={(e) => {
                  // Si está siendo arrastrada, no abrir el sheet
                  if (snapshot.isDragging) {
                    e.stopPropagation();
                    return;
                  }
                  
                  // Si es tarea publicada, abrir el sheet
                  if (task.status === "PUBLISHED") {
                    e.stopPropagation();
                    onCardClick(task);
                    return;
                  }
                  
                  // Para tareas no publicadas, abrir sheet normalmente
                  e.stopPropagation();
                  onCardClick(task);
                }}
              >
              {/* Fotos de los usuarios asignados */}
              {assignees.length > 0 && task.status !== "PUBLISHED" && (
                <div className="absolute top-2 right-2 z-20 flex flex-col -space-y-1">
                  {assignees.map((assignee) => (
                    <Avatar key={assignee.id} className="h-5 w-5 ring-2 ring-background" title={assignee.name}>
                      <AvatarImage src={assignee.image || undefined} alt={assignee.name} />
                      <AvatarFallback className="text-[9px] font-semibold">
                        {getUserInitials(assignee.name)}
                      </AvatarFallback>
                    </Avatar>
                  ))}
                </div>
              )}

              <CardContent className="p-[0.45rem]">
                {/* Para tareas publicadas: Vista compacta minimalista */}
                {task.status === "PUBLISHED" ? (
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <h4 className="font-semibold text-sm leading-snug line-clamp-2">
                        {task.title}
                      </h4>
                      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                        <ClientAvatar {...task.client} size={16} />
                        <span className="truncate">{task.client.name}</span>
                      </div>
                    </div>
                    <CheckCircle2 className="h-3 w-3 md:h-4 md:w-4 text-emerald-500 flex-shrink-0 ml-2" />
                  </div>
                ) : (
                  // Para tareas NO publicadas: Vista completa
                  <>
                    {/* Título con padding para evitar superposición con checkbox */}
                    <h4 className="font-semibold text-sm leading-snug line-clamp-2 pr-8">
                      {task.title}
                    </h4>

                    {/* Cliente */}
                    <div className="flex items-center gap-1 flex-wrap mt-1">
                      <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
                        <ClientAvatar {...task.client} size={16} />
                        <span className="truncate">{task.client.name}</span>
                      </span>
                      {(task.status === "REVIEW_CLIENT" || task.status === "APPROVED" || task.status === "CLIENT_APPROVED") && (
                        <Badge
                          variant="default"
                          className="flex items-center gap-1 rounded-sm bg-emerald-600 px-1.5 py-0 text-xs font-medium text-white hover:bg-emerald-600"
                        >
                          {task.status === "CLIENT_APPROVED" && (
                            <CheckCircle2 className="h-2 w-2 md:h-2.5 md:w-2.5" />
                          )}
                          {task.status === "REVIEW_CLIENT" 
                            ? "En Rev." 
                            : task.status === "CLIENT_APPROVED"
                            ? "Aprobado"
                            : "Aprobado"}
                        </Badge>
                      )}
                      {(task.status === "APPROVED" || task.status === "CLIENT_APPROVED") && isCoverPending(task) && (
                        <span className="rounded-sm bg-amber-500/15 px-1.5 text-xs font-medium text-amber-800 dark:text-amber-300">Falta portada</span>
                      )}
                      {task.client.brandAssets && task.client.brandAssets.length > 0 && (
                        <div
                          className="flex items-center"
                          title={`${task.client.brandAssets.length} recursos de marca disponibles`}
                        >
                          <ImageIcon className="h-2 w-2 md:h-2.5 md:w-2.5 text-primary" />
                        </div>
                      )}
                    </div>

                    {/* Tipo e Icono - Oculto en vista compacta */}
                    {!isCompactView && (
                      <div className="flex items-center gap-1 text-xs md:text-xs text-muted-foreground mt-1">
                        {getTypeIcon(task.type)}
                        <span className="truncate">{getTypeLabel(task.type)}</span>
                      </div>
                    )}

                    {/* Fecha de entrega interna - Oculta en vista compacta y en IDEA */}
                    {showDateRow && (
                      <div className={`text-xs md:text-xs flex items-center gap-1 mt-1 ${
                        displayDate && (isOverdue || isToday(new Date(displayDate)))
                          ? "text-[hsl(var(--theme-warning))] font-medium"
                          : "text-muted-foreground"
                      }`}>
                        <CalendarDays className="h-3 w-3 shrink-0" aria-hidden />
                        {displayDate ? (
                          <span className="truncate">
                            {format(new Date(displayDate), isThisYear(new Date(displayDate)) ? "dd MMM" : "dd MMM yyyy")}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            Sin fecha
                          </span>
                        )}
                        {displayDate && isOverdue && (
                          <span
                            className="inline-flex items-center gap-0.5 text-xs font-medium text-[hsl(var(--theme-warning))]"
                            title="La fecha ya pasó: actualízala"
                          >
                            <AlertCircle className="h-3 w-3" aria-hidden />
                            <span className="hidden truncate sm:inline">Actualizar</span>
                          </span>
                        )}
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
            </ContentCardContextMenu>
          </div>
        </div>
      )}
    </Draggable>
  );
});
