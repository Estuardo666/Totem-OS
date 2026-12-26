"use server";

import { publishContentRefresh } from "@/lib/content-events";
import { requireActor, requireAdmin, requireClientAccess, requireTaskAccess } from "@/lib/server-access";
import { taskScope } from "@/lib/access-policy";
import { canEditCover } from "@/lib/content-cover";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { pusherServer } from "@/lib/pusher";
import { appendSystemReviewNote } from "@/lib/content-review";
import { createContentTaskSchema, updateContentTaskSchema, updateTaskMetricsSchema, dynamicTaskMetricsSchema, batchCreateContentTasksSchema } from "@/schemas/content";
import type { ApiResponse } from "@/types";
import type { ContentTask, Prisma, TaskMetrics } from "@prisma/client";
import { notifyAdminsWithPush, sendNotification } from "@/lib/system-notifications";
import { runAfterResponse } from "@/lib/after-response";
import { z } from "zod";
import { auth } from "@/auth";

/**
 * Dispara evento de Pusher para actualizar el dashboard de usuarios afectados
 */
async function triggerDashboardUpdate(userIds: string[]): Promise<void> {
  const uniqueUserIds = [...new Set(userIds)].filter(Boolean);

  await Promise.all(uniqueUserIds.map(async (userId) => {
    try {
      await pusherServer.trigger(`private-user-${userId}`, "update-dashboard", {
        message: "Dashboard actualizado",
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      // No fallar la operación si Pusher falla
      console.error(`Error al enviar evento de actualización a usuario ${userId}:`, error);
    }
  }));
}

function shouldResetPublicationDates(previousStatus: string, nextStatus: string) {
  return previousStatus === "IDEA" && nextStatus === "SCRIPT";
}

// Tipo para ContentTask con relación de cliente incluida
export type ContentTaskWithClient = Prisma.ContentTaskGetPayload<{
  include: {
    client: {
      select: {
        id: true;
        name: true;
        logo: true;
        color: true;
        status: true;
        editorId: true;
        communityId: true;
        brandAssets: {
          select: {
            id: true;
            name: true;
            url: true;
            fileType: true;
          };
        };
      };
    };
    assignedEditor: {
      select: {
        id: true;
        name: true;
        image: true;
      };
    };
    assignedCommunity: {
      select: {
        id: true;
        name: true;
        image: true;
      };
    };
  };
}>;

const taskClientSelect = { id: true, editorId: true, communityId: true, name: true, logo: true } as const;
type TaskClient = Prisma.ClientGetPayload<{ select: typeof taskClientSelect }>;

async function persistTask(
  validatedData: ReturnType<typeof createContentTaskSchema.parse>,
  client: TaskClient | null | undefined
) {
  const assignedEditorId = validatedData.assignedEditorId ?? client?.editorId ?? null;
  const assignedCommunityId = validatedData.assignedCommunityId ?? client?.communityId ?? null;

  const task = await db.contentTask.create({
    data: {
      title: validatedData.title,
      type: validatedData.type,
      status: validatedData.status ?? "IDEA",
      dueDate: validatedData.dueDate ?? null,
      scheduledAt: validatedData.scheduledAt ?? null,
      clientId: validatedData.clientId,
      assignedEditorId,
      assignedCommunityId,
      assignedAt: (assignedEditorId || assignedCommunityId) ? new Date() : null,
      shootId: validatedData.shootId ?? null,
      reviewToken: validatedData.reviewToken ?? null,
      clientFeedback: validatedData.clientFeedback ?? null,
      publishedAt: validatedData.publishedAt ?? null,
      postCopy: validatedData.postCopy ?? null,
      coverImageUrl: validatedData.coverImageUrl ?? null,
      audioBriefUrl: validatedData.audioBriefUrl ?? null,
    },
  });

  return { 
    task, 
    clientName: client?.name ?? null, 
    clientLogo: client?.logo ?? null,
    assignedEditorId, 
    assignedCommunityId 
  };
}

function revalidateTaskViews() {
  revalidatePath("/content");
  revalidatePath("/content/dashboard");
  revalidatePath("/");
}

/** Refresca los tableros abiertos. Un fallo de Pusher no afecta a lo guardado. */
async function refreshOpenBoards() {
  try {
    await publishContentRefresh();
  } catch (error) {
    console.error("Error al enviar el refresco del tablero a Pusher:", error);
  }
}

/** Avisos de una tarea nueva: asignados, tableros abiertos y administradores. */
async function notifyTaskCreated(
  { task, clientName, clientLogo, assignedEditorId, assignedCommunityId }: Awaited<ReturnType<typeof persistTask>>,
  createdBy: string
) {
  const notifyAssignee = async (userId: string | null, roleLabel: string) => {
    if (!userId || userId === createdBy) return;
    await sendNotification({
      userId,
      message: `Se te ha asignado una nueva tarea como ${roleLabel}: "${task.title}"${clientName ? ` para ${clientName}` : ""}`,
      type: "ASSIGNED",
      createdBy,
      clientLogo: clientLogo || undefined,
      clientName: clientName || undefined,
    });
  };

  await Promise.all([
    refreshOpenBoards(),
    triggerDashboardUpdate([assignedEditorId ?? "", assignedCommunityId ?? "", createdBy]),
    notifyAssignee(assignedEditorId, "Editor"),
    notifyAssignee(assignedCommunityId, "Community"),
    notifyAdminsWithPush(
      "Nueva tarea creada",
      `Se creó una nueva tarea ${assignedEditorId || assignedCommunityId ? "asignada" : "sin asignar"}: ${task.title}${clientName ? ` - ${clientName}` : ""}`,
      "ADMIN_ALERT",
      "/content",
      createdBy,
      clientLogo || undefined // Rich media: logo del cliente
    ),
  ]);
}

/**
 * Server Action para crear una tarea de contenido
 */
export async function createTask(
  input: unknown
): Promise<ApiResponse<ContentTask>> {
  try {
    const actor = await requireAdmin();
    const validatedData = createContentTaskSchema.parse(input);
    const client = await db.client.findUnique({
      where: { id: validatedData.clientId },
      select: taskClientSelect,
    });
    const created = await persistTask(validatedData, client);

    revalidateTaskViews();
    await runAfterResponse("avisos de tarea nueva", () => notifyTaskCreated(created, actor.userId));

    return { success: true, data: created.task };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al crear tarea",
    };
  }
}

export async function createTasksBatch(
  input: unknown
): Promise<ApiResponse<{ created: ContentTask[]; errors: string[] }>> {
  try {
    await requireAdmin();
    const { tasks } = batchCreateContentTasksSchema.parse(input);

    const clients = await db.client.findMany({
      where: { id: { in: [...new Set(tasks.map((task) => task.clientId))] } },
      select: taskClientSelect,
    });
    const clientsById = new Map(clients.map((client) => [client.id, client]));

    // Las tareas son independientes: se guardan a la vez y un fallo no frena al resto.
    const results = await Promise.allSettled(
      tasks.map((task) => persistTask(task, clientsById.get(task.clientId)))
    );
    const saved = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    const errors = results.flatMap((result, index) =>
      result.status === "rejected"
        ? [`${tasks[index].title}: ${result.reason instanceof Error ? result.reason.message : "Error desconocido"}`]
        : []
    );
    const created = saved.map(({ task }) => task);

    if (created.length > 0) {
      revalidateTaskViews();

      // Un solo aviso para todo el lote.
      await runAfterResponse("avisos de tareas en lote", async () => {
        const clientSummary = [...new Set(saved.flatMap(({ clientName }) => clientName ?? []))].join(", ");
        const taskSummary = created.length === 1 ? "1 tarea creada" : `${created.length} tareas creadas`;

        await Promise.all([
          refreshOpenBoards(),
          triggerDashboardUpdate(
            saved.flatMap(({ assignedEditorId, assignedCommunityId }) => [assignedEditorId ?? "", assignedCommunityId ?? ""])
          ),
          notifyAdminsWithPush(
            "Tareas creadas en lote",
            `${taskSummary}${clientSummary ? ` para ${clientSummary}` : ""}`,
            "ADMIN_ALERT",
            "/content",
            undefined,
            saved.find(({ clientLogo }) => clientLogo)?.clientLogo ?? undefined // Rich media: logo del primer cliente
          ),
        ]);
      });
    }

    return {
      success: errors.length === 0,
      data: { created, errors },
      error: errors.length ? "Algunas tareas no se pudieron crear" : undefined,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al crear tareas en lote",
    };
  }
}

/**
 * Server Action para obtener todas las tareas de contenido
 * Retorna las tareas ordenadas por fecha de entrega ascendente (más urgente primero)
 * Incluye la relación del cliente para mostrar su nombre
 * Filtra por rol: EDITOR solo ve sus tareas asignadas, ADMIN ve todas (a menos que showOnlyMine sea true)
 */
export async function getTasks(
  showOnlyMine?: boolean,
  options: { includeBrandAssets?: boolean; clientId?: string } = {}
): Promise<ApiResponse<ContentTaskWithClient[]>> {
  const includeBrandAssets = options.includeBrandAssets ?? true;
  try {
    const actor = await requireActor("content.read");
    const whereClause = {
      AND: [
        { client: { status: { not: "INACTIVE" } } },
        taskScope(actor),
        ...(options.clientId ? [{ clientId: String(options.clientId) }] : []),
        ...(actor.role === "ADMIN" && showOnlyMine ? [{ OR: [
          { assignedEditorId: actor.userId }, { assignedCommunityId: actor.userId },
          { status: "CLIENT_APPROVED" },
        ] }] : []),
      ],
    };

    const tasks = await db.contentTask.findMany({
      where: whereClause,
      include: {
        client: {
          select: {
            id: true,
            name: true,
            logo: true,
            color: true,
            status: true,
            editorId: true,
            communityId: true,
            // El home no usa los assets de marca; omitirlos evita traer
            // todos los assets de cada cliente repetidos por tarea.
            brandAssets: includeBrandAssets
              ? {
                  select: {
                    id: true,
                    name: true,
                    url: true,
                    fileType: true,
                  },
                }
              : false,
          },
        },
        assignedEditor: {
          select: {
            id: true,
            name: true,
            image: true,
          },
        },
        assignedCommunity: {
          select: {
            id: true,
            name: true,
            image: true,
          },
        },
      },
      orderBy: {
        dueDate: "asc", // Ordena por fecha ascendente (nulls al final por defecto)
      },
    }) as ContentTaskWithClient[];

    // Cliente y responsables se repiten en cientos de tareas. Al compartir el
    // mismo objeto, React lo envía una sola vez y la página pesa bastante menos.
    const shared = new Map<string, unknown>();
    const share = <T extends { id: string } | null>(value: T): T => {
      if (!value) return value;
      if (!shared.has(value.id)) shared.set(value.id, value);
      return shared.get(value.id) as T;
    };

    return {
      success: true,
      data: tasks.map((task) => ({
        ...task,
        client: share(task.client),
        assignedEditor: share(task.assignedEditor),
        assignedCommunity: share(task.assignedCommunity),
        reviewToken: actor.role === "ADMIN" ? task.reviewToken : null,
      })),
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al obtener tareas",
    };
  }
}

const coverChangeSchema = z.union([
  z.object({ image: z.string().url().max(2048).refine((url) => url.startsWith("https://"), "El enlace debe empezar por https://").nullable() }).strict(),
  z.object({ ready: z.boolean() }).strict(),
]);

export type CoverChange = z.input<typeof coverChangeSchema>;
export type CoverState = Pick<ContentTask, "coverImageUrl" | "coverReadyAt">;

/** Guarda la imagen de portada, o la marca como hecha sin subirla. Quitar la imagen la deja pendiente. */
export async function updateTaskCover(taskId: string, change: CoverChange): Promise<ApiResponse<CoverState>> {
  try {
    const actor = await requireTaskAccess(taskId);
    const parsed = coverChangeSchema.safeParse(change);
    if (!parsed.success) return { success: false, error: "La imagen de portada no es válida" };
    const task = await db.contentTask.findUniqueOrThrow({
      where: { id: taskId },
      select: { assignedEditorId: true, assignedCommunityId: true },
    });
    if (!canEditCover(actor, task)) return { success: false, error: "No tienes permiso para cambiar esta portada" };

    const cover = await db.contentTask.update({
      where: { id: taskId },
      data: "image" in parsed.data
        ? { coverImageUrl: parsed.data.image, coverReadyAt: null }
        : { coverReadyAt: parsed.data.ready ? new Date() : null },
      select: { coverImageUrl: true, coverReadyAt: true },
    });
    revalidateTaskViews();
    await runAfterResponse("portada", refreshOpenBoards);
    return { success: true, data: cover };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Error al guardar la portada" };
  }
}

/** Una sola tarea con los datos que necesita su ficha, para abrirla fuera del tablero. */
export async function getTaskDetail(taskId: string): Promise<ApiResponse<ContentTaskWithClient>> {
  try {
    const actor = await requireTaskAccess(taskId);
    const person = { select: { id: true, name: true, image: true } } as const;
    const task = await db.contentTask.findUnique({
      where: { id: taskId },
      include: {
        client: {
          select: {
            id: true, name: true, logo: true, color: true, status: true, editorId: true, communityId: true,
            brandAssets: { select: { id: true, name: true, url: true, fileType: true } },
          },
        },
        assignedEditor: person,
        assignedCommunity: person,
      },
    });
    if (!task) return { success: false, error: "Tarea no disponible" };
    return { success: true, data: { ...task, reviewToken: actor.role === "ADMIN" ? task.reviewToken : null } };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Error al abrir la tarea" };
  }
}

/**
 * Server Action para obtener tareas pendientes del usuario logueado
 * Retorna el conteo de tareas asignadas al usuario
 * 
 * REGLAS DE NEGOCIO CRÍTICAS:
 * - EDITOR: Solo cuenta tareas en estados RECORDED, EDITING, REVIEW_CLIENT
 *   NO cuenta CLIENT_APPROVED, APPROVED, PUBLISHED
 * - COMMUNITY (specialty): Solo cuenta tareas en estado CLIENT_APPROVED
 *   NO cuenta estados previos ni PUBLICADO
 */
export async function getPendingTasksCount(): Promise<ApiResponse<number>> {
  try {
    // Obtener sesión directamente
    const { auth } = await import("@/auth");
    const session = await auth();
    const sessionUserId = session?.user?.id;

    // Si no hay userId en la sesión, retornar 0
    if (!sessionUserId) {
      return { success: true, data: 0 };
    }

    const userRole = session?.user?.role;

    // ADMIN: ver todas las tareas CLIENT_APPROVED como pendientes (listas para publicar)
    if (userRole === "ADMIN") {
      const count = await db.contentTask.count({
        where: {
          status: "CLIENT_APPROVED",
          client: { status: { not: "INACTIVE" } },
        },
      });
      return { success: true, data: count };
    }

    // Obtener specialty del usuario desde la base de datos
    const user = await db.user.findUnique({
      where: { id: sessionUserId },
      select: { specialty: true },
    });

    const normalizedSpecialty = user?.specialty?.toUpperCase() ?? null;

    // Si es COMMUNITY, contar tareas con estados donde es responsable
    if (normalizedSpecialty?.includes("COMMUNITY")) {
      const count = await db.contentTask.count({
        where: {
          assignedCommunityId: sessionUserId,
          status: {
            in: ["IDEA", "SCRIPT", "CLIENT_APPROVED"],
          },
          client: {
            status: { not: "INACTIVE" },
          },
        },
      });
      return { success: true, data: count };
    }

    // Para EDITOR o cualquier otro usuario, contar tareas asignadas como editor
    // Estados válidos: RECORDED, EDITING, REVIEW_CLIENT
    // NO incluir: CLIENT_APPROVED, APPROVED, PUBLISHED
    const validStatuses = ["RECORDED", "EDITING", "REVIEW_CLIENT"];
    
    const count = await db.contentTask.count({
      where: {
        assignedEditorId: sessionUserId,
        status: {
          in: validStatuses,
        },
        client: {
          status: { not: "INACTIVE" },
        },
      },
    });

    return { success: true, data: count };
  } catch (error) {
    console.error("❌ Error en getPendingTasksCount:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al obtener conteo de tareas",
    };
  }
}

/**
 * Server Action para actualizar el estado de una tarea
 * Valida el nuevo estado y actualiza en Prisma
 * Si el estado cambia a PUBLISHED, verifica el cumplimiento del contrato y crea transacción automática
 */
export async function updateTaskStatus(
  taskId: string,
  newStatus: string
): Promise<ApiResponse<ContentTask>> {
  try {
    const accessActor = await requireTaskAccess(taskId, { status: newStatus });
    // Validar que el status sea válido
    const validStatuses = [
      "IDEA",
      "SCRIPT",
      "RECORDED",
      "EDITING",
      "REVIEW_INTERNAL",
      "REVIEW_CLIENT",
      "CLIENT_APPROVED",
      "APPROVED",
      "PAUSED",
      "CANCELLED",
      "REJECTED",
      "PUBLISHED",
    ];

    if (!validStatuses.includes(newStatus)) {
      return {
        success: false,
        error: "Estado inválido",
      };
    }

    // Obtener la tarea actual para verificar si cambia a PUBLISHED y obtener el cliente
    const currentTask = await db.contentTask.findUnique({
      where: { id: taskId },
      select: { 
        status: true, 
        clientId: true, 
        assignedEditorId: true,
        assignedCommunityId: true,
        title: true,
        clientFeedback: true,
        client: {
          select: { name: true, logo: true },
        },
      },
    });

    if (!currentTask) {
      return {
        success: false,
        error: "Tarea no encontrada",
      };
    }

    // Obtener sesión para notificaciones
    const { auth } = await import("@/auth");
    const session = await auth();
    const sessionUserId = session?.user?.id;

    const isChangingToPublished = newStatus === "PUBLISHED" && currentTask.status !== "PUBLISHED";
    const isChangingToClientApproved = newStatus === "CLIENT_APPROVED" && currentTask.status !== "CLIENT_APPROVED";
    const isChangingToEditing = newStatus === "EDITING" && currentTask.status !== "EDITING";
    const shouldResetDates = shouldResetPublicationDates(currentTask.status, newStatus);

    // Guardar IDs previos antes de reasignar (para notificaciones)
    const previousEditorId = currentTask.assignedEditorId;
    const previousCommunityId = currentTask.assignedCommunityId;

    // Obtener el cliente para verificar editorId y communityId
    let newAssignedCommunityId: string | null | undefined = undefined;
    let newAssignedEditorId: string | null | undefined = undefined;
    let shouldUpdateAssignedAt = false;
    let adminIdToNotify: string | null = null;

    if (isChangingToClientApproved) {
      // No se reasigna: mantener el assignedCommunityId original
      // Buscar al admin para notificarle que la tarea está lista para publicar
      const adminUser = await db.user.findFirst({
        where: { roleCode: "ADMIN" },
        select: { id: true },
      });
      adminIdToNotify = adminUser?.id ?? null;
      console.log(`[CLIENT_APPROVED] Tarea "${currentTask.title}" aprobada. Admin notificado (${adminIdToNotify}). CM original conservado.`);
    } else if (isChangingToEditing && accessActor.role === "ADMIN") {
      // Pase de estafeta: EDITING -> reasignar al editorId
      const client = await db.client.findUnique({
        where: { id: currentTask.clientId },
        select: { editorId: true },
      });
      if (client?.editorId) {
        newAssignedEditorId = client.editorId;
        shouldUpdateAssignedAt = true;
      }
    }

    // Actualizar la tarea
    const task = await db.contentTask.update({
      where: { id: taskId, AND: [taskScope(accessActor), { status: accessActor.taskStatus }] },
      data: {
        status: newStatus,
        // Si cambia a PUBLISHED, actualizar publishedAt
        ...(isChangingToPublished && { publishedAt: new Date() }),
        ...(shouldResetDates && {
          scheduledAt: null,
          dueDate: null,
          publishedAt: null,
        }),
        // Pase de estafeta: actualizar assignedCommunityId/assignedEditorId y assignedAt
        ...(newAssignedCommunityId !== undefined && {
          assignedCommunityId: newAssignedCommunityId,
        }),
        ...(newAssignedEditorId !== undefined && {
          assignedEditorId: newAssignedEditorId,
        }),
        ...(shouldUpdateAssignedAt && { assignedAt: new Date() }),
        // Log de auditoría: agregar comentario automático si cambió a CLIENT_APPROVED
        ...(isChangingToClientApproved && {
          clientFeedback: appendSystemReviewNote(
            currentTask.clientFeedback,
            "Estado cambiado a Aprobado Cliente. Lista para publicar."
          ),
        }),
      },
    });

    // Enviar notificaciones por cambio de estado
    try {
      const statusLabels: Record<string, string> = {
        IDEA: "Idea",
        SCRIPT: "Guión",
        RECORDED: "Grabado",
        EDITING: "Editando",
        REVIEW_INTERNAL: "Revisión Interna",
        REVIEW_CLIENT: "Revisión Cliente",
        CLIENT_APPROVED: "Aprobado por Cliente",
        APPROVED: "Aprobado",
        PAUSED: "En pausa",
        CANCELLED: "Cancelado",
        REJECTED: "Rechazado",
        PUBLISHED: "Publicado",
      };

      const statusLabel = statusLabels[newStatus] || newStatus;
      const oldStatusLabel = statusLabels[currentTask.status] || currentTask.status;

      const clientLogo = currentTask.client?.logo || undefined;
      const clientName = currentTask.client?.name || undefined;

      // Notificaciones específicas cuando cambia a CLIENT_APPROVED
      if (isChangingToClientApproved) {
        // Notificar al admin (Paty) que la tarea está lista para publicar
        if (adminIdToNotify && adminIdToNotify !== sessionUserId) {
          await sendNotification({
            userId: adminIdToNotify,
            message: `✅ Tarea lista para publicar: "${currentTask.title}" ha sido aprobada por el cliente.`,
            type: "ASSIGNED",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }

        // Notificar al Community Manager original (si existe y es diferente del admin)
        if (previousCommunityId && previousCommunityId !== adminIdToNotify && previousCommunityId !== sessionUserId) {
          await sendNotification({
            userId: previousCommunityId,
            message: `✅ Tarea "${currentTask.title}" aprobada por el cliente, lista para publicar.`,
            type: "STATUS_CHANGE",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }

        // Notificar al Editor previo (si existe y es diferente del admin)
        if (previousEditorId && previousEditorId !== adminIdToNotify && previousEditorId !== sessionUserId) {
          await sendNotification({
            userId: previousEditorId,
            message: `👍 ¡Buen trabajo! Tu tarea "${currentTask.title}" ha sido aprobada por el cliente.`,
            type: "STATUS_CHANGE",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }
      } else {
        // Notificaciones estándar para otros cambios de estado
        // Notificar al editor asignado
        const targetEditorId = newAssignedEditorId ?? currentTask.assignedEditorId;
        if (targetEditorId && targetEditorId !== sessionUserId && currentTask.status !== newStatus) {
          await sendNotification({
            userId: targetEditorId,
            message: `La tarea "${currentTask.title}" cambió de estado: ${oldStatusLabel} → ${statusLabel}${currentTask.client ? ` (${currentTask.client.name})` : ""}`,
            type: "STATUS_CHANGE",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }

        // Si se reasignó la tarea, notificar al nuevo asignado
        if (newAssignedEditorId && newAssignedEditorId !== currentTask.assignedEditorId && newAssignedEditorId !== sessionUserId) {
          await sendNotification({
            userId: newAssignedEditorId,
            message: `Se te ha asignado la tarea "${currentTask.title}"${currentTask.client ? ` para ${currentTask.client.name}` : ""}`,
            type: "ASSIGNED",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }
      }
    } catch (error) {
      console.error("❌ Error al enviar notificaciones de cambio de estado:", error);
      // No fallar la operación si las notificaciones fallan
    }

    // --- BLOQUE PUSHER START ---
    // Disparar evento para el Kanban
    try {
      await publishContentRefresh();
      console.log("[SERVER] Evento Kanban enviado a Pusher");
    } catch (error) {
      console.error("❌ [SERVER] Error disparando a Pusher (Kanban):", error);
    }

    // Disparar eventos de actualización del dashboard para usuarios afectados
    const affectedUserIds: string[] = [];
    if (previousEditorId) {
      affectedUserIds.push(previousEditorId);
    }
    if (previousCommunityId) {
      affectedUserIds.push(previousCommunityId);
    }
    if (newAssignedEditorId) {
      affectedUserIds.push(newAssignedEditorId);
    }
    if (newAssignedCommunityId) {
      affectedUserIds.push(newAssignedCommunityId);
    }
    if (adminIdToNotify && !affectedUserIds.includes(adminIdToNotify)) {
      affectedUserIds.push(adminIdToNotify);
    }
    if (sessionUserId && !affectedUserIds.includes(sessionUserId)) {
      affectedUserIds.push(sessionUserId);
    }
    
    await triggerDashboardUpdate(affectedUserIds);
    // --- BLOQUE PUSHER END ---

    // Si cambió a PUBLISHED, verificar cumplimiento del contrato
    if (isChangingToPublished && currentTask?.clientId) {
      const { checkAndCreateAutomaticTransaction } = await import("@/lib/finance-logic");
      const result = await checkAndCreateAutomaticTransaction(currentTask.clientId);
      
      if (result.created) {
        console.log(`✅ Cobro automático creado para cliente ${currentTask.clientId}`);
      }
    }

    // Revalidar la ruta de contenido y Dashboard (por si se creó una transacción)
    revalidatePath("/content");
    revalidatePath("/content/dashboard");
    revalidatePath("/");
    revalidatePath("/finance");

    return { success: true, data: accessActor.role === "ADMIN" ? task : { ...task, reviewToken: null } };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Error al actualizar el estado de la tarea",
    };
  }
}

/**
 * Server Action para actualizar una tarea de contenido
 * Permite actualizar título, fecha, tipo y otros campos
 * Si el estado cambia a PUBLISHED, verifica el cumplimiento del contrato y crea transacción automática
 */
export async function updateTask(
  id: string,
  input: unknown
): Promise<ApiResponse<ContentTask>> {
  try {
    const accessChanges = updateContentTaskSchema.parse(input);
    const accessActor = await requireTaskAccess(id, accessChanges);
    // Validar con Zod
    const validatedData = updateContentTaskSchema.parse(input);

    // Obtener la tarea actual ANTES de actualizar para comparar cambios
    const taskBefore = await db.contentTask.findUnique({
      where: { id },
      select: { 
        status: true, 
        clientId: true, 
        assignedEditorId: true,
        assignedCommunityId: true,
        title: true,
        clientFeedback: true,
        client: {
          select: { name: true, logo: true },
        },
      },
    });

    if (!taskBefore) {
      return {
        success: false,
        error: "Tarea no encontrada",
      };
    }

    // Obtener sesión para notificaciones
    const { auth } = await import("@/auth");
    const session = await auth();
    const sessionUserId = session?.user?.id;

    const isChangingToPublished = 
      validatedData.status === "PUBLISHED" && 
      taskBefore.status !== "PUBLISHED";
    
    const isChangingToClientApproved = 
      validatedData.status === "CLIENT_APPROVED" && 
      taskBefore.status !== "CLIENT_APPROVED";
    const shouldResetDates = Boolean(
      validatedData.status && shouldResetPublicationDates(taskBefore.status, validatedData.status)
    );

    // Guardar los IDs previos antes de reasignar (para notificaciones)
    const previousEditorId = taskBefore.assignedEditorId;
    const previousCommunityId = taskBefore.assignedCommunityId;

    // No se reasigna al pasar a CLIENT_APPROVED: se mantiene el CM original
    let newAssignedCommunityId: string | null | undefined = undefined;
    let newAssignedEditorId: string | null | undefined = undefined;
    let shouldUpdateAssignedAt = false;
    let adminIdToNotify: string | null = null;

    if (isChangingToClientApproved) {
      // Buscar al admin para notificarle que la tarea está lista para publicar
      const adminUser = await db.user.findFirst({
        where: { roleCode: "ADMIN" },
        select: { id: true },
      });
      adminIdToNotify = adminUser?.id ?? null;
      console.log(`✅ [CLIENT_APPROVED] Tarea "${taskBefore.title}" aprobada. Admin notificado (${adminIdToNotify}). CM original conservado.`);
    } else {
      // Detectar si cambió el responsable manualmente
      newAssignedEditorId = validatedData.assignedEditorId !== undefined 
        ? validatedData.assignedEditorId || null 
        : taskBefore.assignedEditorId;
      newAssignedCommunityId = validatedData.assignedCommunityId !== undefined 
        ? validatedData.assignedCommunityId || null 
        : taskBefore.assignedCommunityId;
    }

    const assignedEditorIdChanged = taskBefore.assignedEditorId !== newAssignedEditorId;
    const assignedCommunityIdChanged = taskBefore.assignedCommunityId !== newAssignedCommunityId;

    // Actualizar la tarea
    const task = await db.contentTask.update({
      where: { id, AND: [taskScope(accessActor), { status: accessActor.taskStatus }] },
      data: {
        ...(validatedData.title && { title: validatedData.title }),
        ...(validatedData.type && { type: validatedData.type }),
        ...(validatedData.priority && { priority: validatedData.priority }),
        ...(validatedData.dueDate !== undefined && {
          dueDate: validatedData.dueDate ? new Date(validatedData.dueDate) : null,
        }),
        ...(validatedData.scheduledAt !== undefined && {
          scheduledAt: validatedData.scheduledAt ? new Date(validatedData.scheduledAt) : null,
        }),
        ...(shouldResetDates && {
          scheduledAt: null,
          dueDate: null,
          publishedAt: null,
        }),
        ...(validatedData.status && { status: validatedData.status }),
        ...(validatedData.assignedEditorId !== undefined && {
          assignedEditorId: validatedData.assignedEditorId || null,
        }),
        ...(validatedData.assignedCommunityId !== undefined && {
          assignedCommunityId: validatedData.assignedCommunityId || null,
        }),
        // Actualizar assignedAt si se asignó algún usuario (nuevo o cambio)
        ...((shouldUpdateAssignedAt || 
             (validatedData.assignedEditorId !== undefined && validatedData.assignedEditorId && (!taskBefore.assignedEditorId || taskBefore.assignedEditorId !== validatedData.assignedEditorId)) ||
             (validatedData.assignedCommunityId !== undefined && validatedData.assignedCommunityId && (!taskBefore.assignedCommunityId || taskBefore.assignedCommunityId !== validatedData.assignedCommunityId)))
          ? { assignedAt: new Date() }
          : {}),
        // Log de auditoría y clientFeedback
        ...(isChangingToClientApproved
          ? {
              clientFeedback: validatedData.clientFeedback !== undefined
                ? appendSystemReviewNote(validatedData.clientFeedback, "Estado cambiado a Aprobado Cliente. Lista para publicar.")
                : appendSystemReviewNote(taskBefore.clientFeedback, "Estado cambiado a Aprobado Cliente. Lista para publicar."),
            }
          : validatedData.clientFeedback !== undefined
          ? { clientFeedback: validatedData.clientFeedback }
          : {}),
        ...(validatedData.postCopy !== undefined && {
          postCopy: validatedData.postCopy || null,
        }),
        ...(validatedData.scriptUrl !== undefined && {
          scriptUrl: validatedData.scriptUrl || null,
        }),
        ...(validatedData.coverImageUrl !== undefined && {
          coverImageUrl: validatedData.coverImageUrl || null,
        }),
        ...(validatedData.audioBriefUrl !== undefined && {
          audioBriefUrl: validatedData.audioBriefUrl || null,
        }),
        // Si cambia a PUBLISHED, actualizar publishedAt
        ...(isChangingToPublished && { publishedAt: new Date() }),
      },
    });

    // Notificaciones específicas para CLIENT_APPROVED o reasignación estándar
    try {
      const clientLogo = taskBefore.client?.logo || undefined;
      const clientName = taskBefore.client?.name || undefined;

      if (isChangingToClientApproved) {
        // Notificaciones cuando cambia a CLIENT_APPROVED
        // Notificar al admin (Paty) que la tarea está lista para publicar
        if (adminIdToNotify && adminIdToNotify !== sessionUserId) {
          await sendNotification({
            userId: adminIdToNotify,
            message: `✅ Tarea lista para publicar: "${taskBefore.title}" ha sido aprobada por el cliente.`,
            type: "ASSIGNED",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }

        // Notificar al Community Manager original (si existe y es diferente del admin)
        if (previousCommunityId && previousCommunityId !== adminIdToNotify && previousCommunityId !== sessionUserId) {
          await sendNotification({
            userId: previousCommunityId,
            message: `✅ Tarea "${taskBefore.title}" aprobada por el cliente, lista para publicar.`,
            type: "STATUS_CHANGE",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }

        // Notificar al Editor previo (si existe y es diferente del admin)
        if (previousEditorId && previousEditorId !== adminIdToNotify && previousEditorId !== sessionUserId) {
          await sendNotification({
            userId: previousEditorId,
            message: `👍 ¡Buen trabajo! Tu tarea "${taskBefore.title}" ha sido aprobada por el cliente.`,
            type: "STATUS_CHANGE",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }
      } else {
        // Notificaciones estándar para otras reasignaciones
        
        // Notificar al NUEVO editor (si cambió y no es el usuario actual)
        if (assignedEditorIdChanged && newAssignedEditorId && newAssignedEditorId !== sessionUserId) {
          await sendNotification({
            userId: newAssignedEditorId,
            message: `Se te ha asignado la tarea como Editor: "${taskBefore.title}"${taskBefore.client ? ` para ${taskBefore.client.name}` : ""}`,
            type: "ASSIGNED",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }

        // Notificar al ANTERIOR editor (si fue removido y no es el usuario actual)
        if (assignedEditorIdChanged && previousEditorId && previousEditorId !== sessionUserId && previousEditorId !== newAssignedEditorId) {
          await sendNotification({
            userId: previousEditorId,
            message: `Te removieron de la tarea "${taskBefore.title}"${taskBefore.client ? ` de ${taskBefore.client.name}` : ""}`,
            type: "UNASSIGNED",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }
        
        // Notificar al NUEVO community manager (si cambió y no es el usuario actual)
        if (assignedCommunityIdChanged && newAssignedCommunityId && newAssignedCommunityId !== sessionUserId) {
          await sendNotification({
            userId: newAssignedCommunityId,
            message: `Se te ha asignado la tarea como Community: "${taskBefore.title}"${taskBefore.client ? ` para ${taskBefore.client.name}` : ""}`,
            type: "ASSIGNED",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }

        // Notificar al ANTERIOR community manager (si fue removido y no es el usuario actual)
        if (assignedCommunityIdChanged && previousCommunityId && previousCommunityId !== sessionUserId && previousCommunityId !== newAssignedCommunityId) {
          await sendNotification({
            userId: previousCommunityId,
            message: `Te removieron de la tarea "${taskBefore.title}"${taskBefore.client ? ` de ${taskBefore.client.name}` : ""}`,
            type: "UNASSIGNED",
            createdBy: sessionUserId || undefined,
            clientLogo,
            clientName,
          });
        }
      }
    } catch (error) {
      console.error("❌ Error al enviar notificaciones:", error);
      // No fallar la operación si las notificaciones fallan
    }

    // Si cambió a PUBLISHED, verificar cumplimiento del contrato
    if (isChangingToPublished && taskBefore.clientId) {
      const { checkAndCreateAutomaticTransaction } = await import("@/lib/finance-logic");
      const result = await checkAndCreateAutomaticTransaction(taskBefore.clientId);
      
      if (result.created) {
        console.log(`✅ Cobro automático creado para cliente ${taskBefore.clientId}`);
      }
    }

    // Revalidar la ruta de contenido, Dashboard y Finanzas (por si se creó una transacción)
    revalidatePath("/content");
    revalidatePath("/content/dashboard");
    revalidatePath("/");
    revalidatePath("/finance");

    // Disparar eventos de Pusher para actualización en tiempo real
    // Disparar evento para el Kanban
    try {
      await publishContentRefresh();
      console.log("Evento Kanban enviado correctamente");
    } catch (pusherError) {
      console.error("❌ Error al enviar evento de Pusher (Kanban):", pusherError);
      // No fallar la operación si Pusher falla
    }

    // Disparar eventos de actualización del dashboard para usuarios afectados
    const affectedUserIds: string[] = [];
    if (previousEditorId) {
      affectedUserIds.push(previousEditorId);
    }
    if (previousCommunityId) {
      affectedUserIds.push(previousCommunityId);
    }
    if (newAssignedEditorId) {
      affectedUserIds.push(newAssignedEditorId);
    }
    if (newAssignedCommunityId) {
      affectedUserIds.push(newAssignedCommunityId);
    }
    if (adminIdToNotify && !affectedUserIds.includes(adminIdToNotify)) {
      affectedUserIds.push(adminIdToNotify);
    }
    if (sessionUserId && !affectedUserIds.includes(sessionUserId)) {
      affectedUserIds.push(sessionUserId);
    }
    
    await triggerDashboardUpdate(affectedUserIds);

    return { success: true, data: accessActor.role === "ADMIN" ? task : { ...task, reviewToken: null } };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al actualizar tarea",
    };
  }
}

/**
 * Server Action para publicar una tarea rápidamente (Quick Publish)
 * Actualiza el estado a PUBLISHED y establece publishedAt
 * Retorna el resultado para manejo de UI (animaciones, confetti)
 */
export async function quickPublishTask(taskId: string): Promise<ApiResponse<ContentTask>> {
  try {
    await requireAdmin();
    // 1. Verificar que la tarea existe y obtener información previa
    const task = await db.contentTask.findUnique({
      where: { id: taskId },
      select: {
        id: true,
        title: true,
        status: true,
        clientId: true,
        assignedEditorId: true,
        assignedCommunityId: true,
        client: {
          select: { name: true, logo: true },
        },
      },
    });

    if (!task) {
      return {
        success: false,
        error: "Tarea no encontrada",
      };
    }

    // 2. Verificar si ya está publicada
    if (task.status === "PUBLISHED") {
      return {
        success: false,
        error: "Esta tarea ya está publicada",
      };
    }

    // 3. Obtener sesión para auditoría
    const { auth } = await import("@/auth");
    const session = await auth();
    const sessionUserId = session?.user?.id;

    // 4. Actualizar la tarea a PUBLISHED
    const updatedTask = await db.contentTask.update({
      where: { id: taskId },
      data: {
        status: "PUBLISHED",
        publishedAt: new Date(),
      },
    });

    // 5. Notificar al editor y community manager
    try {
      const affectedUserIds: string[] = [];
      const clientLogo = task.client?.logo || undefined;
      const clientName = task.client?.name || undefined;
      
      if (task.assignedEditorId && task.assignedEditorId !== sessionUserId) {
        affectedUserIds.push(task.assignedEditorId);
        await sendNotification({
          userId: task.assignedEditorId,
          message: `🚀 ¡Publicado! La tarea "${task.title}" ha sido publicada exitosamente.`,
          type: "STATUS_CHANGE",
          createdBy: sessionUserId || undefined,
          clientLogo,
          clientName,
        });
      }

      if (task.assignedCommunityId && task.assignedCommunityId !== sessionUserId) {
        affectedUserIds.push(task.assignedCommunityId);
        await sendNotification({
          userId: task.assignedCommunityId,
          message: `🚀 ¡Publicado! La tarea "${task.title}" ha sido publicada exitosamente.`,
          type: "STATUS_CHANGE",
          createdBy: sessionUserId || undefined,
          clientLogo,
          clientName,
        });
      }

      // Disparar eventos de actualización del dashboard
      if (affectedUserIds.length > 0) {
        await triggerDashboardUpdate(affectedUserIds);
      }
    } catch (notificationError) {
      console.error("❌ Error al enviar notificaciones:", notificationError);
    }

    // 6. Verificar cumplimiento del contrato y crear transacción automática
    try {
      const { checkAndCreateAutomaticTransaction } = await import("@/lib/finance-logic");
      const result = await checkAndCreateAutomaticTransaction(task.clientId);
      
      if (result.created) {
        console.log(`✅ Cobro automático creado para cliente ${task.clientId}`);
      }
    } catch (financeError) {
      console.error("❌ Error en lógica financiera:", financeError);
    }

    // 7. Revalidar rutas
    revalidatePath("/content");
    revalidatePath("/content/dashboard");
    revalidatePath("/");
    revalidatePath("/finance");

    // 8. Disparar evento de Pusher para actualización en tiempo real
    try {
      await publishContentRefresh();
      console.log("Evento Quick Publish enviado a Pusher");
    } catch (pusherError) {
      console.error("❌ Error al enviar evento Pusher:", pusherError);
    }

    return { success: true, data: updatedTask };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al publicar tarea",
    };
  }
}

/**
 * Server Action para eliminar una tarea de contenido
 * Solo accesible para ADMIN
 */
export async function deleteTask(id: string): Promise<ApiResponse<void>> {
  try {
    await requireAdmin();
    // Validar autenticación y permisos
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }
    if (session.user.role !== "ADMIN") {
      return { success: false, error: "Solo los administradores pueden eliminar tareas" };
    }

    await db.contentTask.delete({
      where: { id },
    });

    // Revalidar las rutas
    revalidatePath("/content");
    revalidatePath("/"); // Dashboard para actualizar contadores

    // Disparar evento de Pusher para actualización en tiempo real
    try {
      console.log("Enviando evento Pusher: deleteTask");
      await publishContentRefresh();
      console.log("Evento Pusher enviado correctamente");
    } catch (pusherError) {
      console.error("❌ Error al enviar evento de Pusher:", pusherError);
      // No fallar la operación si Pusher falla
    }

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al eliminar tarea",
    };
  }
}

/**
 * Obtiene la configuración de métricas habilitadas para un cliente
 * Retorna un array con los nombres de los campos de métricas que el cliente tiene configurados
 * Si no hay configuración, retorna todas las métricas por defecto
 */
export async function getEnabledMetricsForClient(clientId: string): Promise<string[]> {
  try {
    await requireClientAccess(clientId);
    const client = await db.client.findUnique({
      where: { id: clientId },
      select: { metricsConfig: true },
    });

    if (!client?.metricsConfig) {
      // Si no hay configuración, retornar todas las métricas por defecto
      return [
        "metaViews", "metaLikes", "metaShares", "metaComments", "metaSaves", "metaReach",
        "ttViews", "ttLikes", "ttShares", "ttComments", "ttSaves",
        "totalBudgetSpent", "notes",
        "conversions", "salesCount", "revenue", "conversionSource"
      ];
    }

    try {
      const config = JSON.parse(client.metricsConfig);
      return config.enabledMetrics || [];
    } catch {
      return [];
    }
  } catch (error) {
    console.error("❌ Error al obtener configuración de métricas:", error);
    return [];
  }
}

/**
 * Server Action para obtener las métricas de una tarea junto con la configuración del cliente
 */
export async function getTaskMetrics(
  taskId: string
): Promise<ApiResponse<{ metrics: TaskMetrics | null; enabledMetrics: string[]; clientId: string } | null>> {
  try {
    await requireTaskAccess(taskId);
    // Obtener la tarea para saber a qué cliente pertenece
    const task = await db.contentTask.findUnique({
      where: { id: taskId },
      select: { clientId: true },
    });

    if (!task) {
      return { success: true, data: null };
    }

    // Obtener las métricas de la tarea
    const metrics = await db.taskMetrics.findUnique({
      where: { taskId },
    });

    // Obtener las métricas habilitadas para el cliente
    const enabledMetrics = await getEnabledMetricsForClient(task.clientId);

    return { 
      success: true, 
      data: {
        metrics,
        enabledMetrics,
        clientId: task.clientId
      }
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al obtener métricas",
    };
  }
}

/**
 * Server Action para actualizar o crear métricas de una tarea
 * Valida permisos: EDITOR solo puede editar métricas de sus tareas asignadas
 * Soporta tanto formato estático (campos fijos) como dinámico (basado en configuración del cliente)
 */
export async function updateTaskMetrics(
  input: unknown
): Promise<ApiResponse<TaskMetrics>> {
  try {
    await requireAdmin();
    // 1. Obtener sesión y verificar permisos primero
    const { auth } = await import("@/auth");
    const session = await auth();
    const sessionUserId = session?.user?.id;
    const userRole = session?.user?.role;

    if (!sessionUserId) {
      return {
        success: false,
        error: "No autenticado",
      };
    }

    // 2. Intentar validar como formato dinámico primero
    let validatedData: any;
    let isDynamicFormat = false;
    
    try {
      const dynamicData = dynamicTaskMetricsSchema.parse(input);
      validatedData = dynamicData;
      isDynamicFormat = true;
    } catch (dynamicError) {
      // Si falla, intentar con el formato estático tradicional
      validatedData = updateTaskMetricsSchema.parse(input);
    }

    await requireTaskAccess(validatedData.taskId, {});

    // 3. Verificar que la tarea existe y obtener información
    const task = await db.contentTask.findUnique({
      where: { id: validatedData.taskId },
      select: {
        id: true,
        assignedEditorId: true,
        assignedCommunityId: true,
        clientId: true,
      },
    });

    if (!task) {
      return {
        success: false,
        error: "Tarea no encontrada",
      };
    }

    // 4. Validar permisos: EDITOR solo puede editar métricas de sus tareas asignadas (como editor o community)
    if (userRole === "EDITOR") {
      const isAssignedAsEditor = task.assignedEditorId === sessionUserId;
      const isAssignedAsCommunity = task.assignedCommunityId === sessionUserId;
      if (!isAssignedAsEditor && !isAssignedAsCommunity) {
        return {
          success: false,
          error: "No tienes permisos para editar las métricas de esta tarea",
        };
      }
    }
    // ADMIN puede editar cualquier tarea

    // 5. Preparar datos para upsert
    let metricsData: any = { taskId: validatedData.taskId };

    if (isDynamicFormat) {
      // Formato dinámico: procesar el objeto de métricas
      const metrics = validatedData.metrics;
      
      // Mapear métricas dinámicas al formato del modelo TaskMetrics
      metricsData = {
        taskId: validatedData.taskId,
        metaViews: metrics.metaViews ?? 0,
        metaLikes: metrics.metaLikes ?? 0,
        metaShares: metrics.metaShares ?? 0,
        metaComments: metrics.metaComments ?? 0,
        metaSaves: metrics.metaSaves ?? 0,
        metaReach: metrics.metaReach ?? 0,
        ttViews: metrics.ttViews ?? 0,
        ttLikes: metrics.ttLikes ?? 0,
        ttShares: metrics.ttShares ?? 0,
        ttComments: metrics.ttComments ?? 0,
        ttSaves: metrics.ttSaves ?? 0,
        totalBudgetSpent: metrics.totalBudgetSpent ?? null,
        notes: metrics.notes ?? null,
        conversions: metrics.conversions ?? 0,
        salesCount: metrics.salesCount ?? 0,
        revenue: metrics.revenue ?? 0.0,
        conversionSource: metrics.conversionSource ?? null,
      };
    } else {
      // Formato estático tradicional
      metricsData = {
        taskId: validatedData.taskId,
        metaViews: validatedData.metaViews,
        metaLikes: validatedData.metaLikes,
        metaShares: validatedData.metaShares,
        metaComments: validatedData.metaComments,
        metaSaves: validatedData.metaSaves,
        metaReach: validatedData.metaReach,
        ttViews: validatedData.ttViews,
        ttLikes: validatedData.ttLikes,
        ttShares: validatedData.ttShares,
        ttComments: validatedData.ttComments,
        ttSaves: validatedData.ttSaves,
        totalBudgetSpent: validatedData.totalBudgetSpent,
        notes: validatedData.notes,
        conversions: validatedData.conversions,
        salesCount: validatedData.salesCount,
        revenue: validatedData.revenue,
        conversionSource: validatedData.conversionSource,
      };
    }

    // 6. Calcular todos los KPIs avanzados
    // ER Meta: ((Likes + Comments + Shares + Saves) / Reach) * 100
    const metaTotalEngagement = metricsData.metaLikes + metricsData.metaComments + metricsData.metaShares + metricsData.metaSaves;
    const erMeta = metricsData.metaReach > 0 ? (metaTotalEngagement / metricsData.metaReach) * 100 : 0;

    // ER TikTok: ((Likes + Comments + Shares + Saves) / Views) * 100
    const ttTotalEngagement = metricsData.ttLikes + metricsData.ttComments + metricsData.ttShares + metricsData.ttSaves;
    const erTikTok = metricsData.ttViews > 0 ? (ttTotalEngagement / metricsData.ttViews) * 100 : 0;

    // Total Brand Awareness: Reach Meta + Views TikTok
    const totalBrandAwareness = metricsData.metaReach + metricsData.ttViews;

    // Global Social Proof: Suma total de Likes y Comentarios
    const globalSocialProof = metricsData.metaLikes + metricsData.metaComments + metricsData.ttLikes + metricsData.ttComments;

    // Virality Index: (Total Shares / Total Views) * 100
    const totalShares = metricsData.metaShares + metricsData.ttShares;
    const totalViews = metricsData.metaViews + metricsData.ttViews;
    const viralityIndex = totalViews > 0 ? (totalShares / totalViews) * 100 : 0;

    // Efficiency Score: Promedio ponderado (60% Meta, 40% TikTok)
    const efficiencyScore = erMeta > 0 && erTikTok > 0
      ? erMeta * 0.6 + erTikTok * 0.4
      : erMeta > 0 ? erMeta : erTikTok;

    // 7. Actualizar o crear métricas (upsert)
    const metrics = await db.taskMetrics.upsert({
      where: { taskId: metricsData.taskId },
      update: {
        ...metricsData,
        erMeta,
        erTikTok,
        totalBrandAwareness,
        globalSocialProof,
        viralityIndex,
        efficiencyScore,
        cpa: metricsData.totalBudgetSpent && metricsData.salesCount > 0
          ? metricsData.totalBudgetSpent / metricsData.salesCount
          : 0,
        roas: metricsData.totalBudgetSpent && metricsData.totalBudgetSpent > 0
          ? metricsData.revenue / metricsData.totalBudgetSpent
          : 0,
        conversionRate: (metricsData.metaReach + metricsData.ttViews) > 0
          ? (metricsData.conversions / (metricsData.metaReach + metricsData.ttViews)) * 100
          : 0,
      },
      create: {
        ...metricsData,
        erMeta,
        erTikTok,
        totalBrandAwareness,
        globalSocialProof,
        viralityIndex,
        efficiencyScore,
        cpa: metricsData.totalBudgetSpent && metricsData.salesCount > 0
          ? metricsData.totalBudgetSpent / metricsData.salesCount
          : 0,
        roas: metricsData.totalBudgetSpent && metricsData.totalBudgetSpent > 0
          ? metricsData.revenue / metricsData.totalBudgetSpent
          : 0,
        conversionRate: (metricsData.metaReach + metricsData.ttViews) > 0
          ? (metricsData.conversions / (metricsData.metaReach + metricsData.ttViews)) * 100
          : 0,
      },
    });

    // 8. Revalidar rutas
    revalidatePath("/content");
    revalidatePath("/content/dashboard");
    revalidatePath(`/clients/${task.clientId}`);

    return { success: true, data: metrics };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Error al actualizar métricas",
    };
  }
}

/**
 * Server Action para actualizar múltiples tareas a la vez (bulk operations)
 * Admin/Editor pueden cambiar estado, asignación y prioridad de varias tareas
 */
export async function bulkUpdateTasks(
  input: unknown
): Promise<ApiResponse<{ updated: ContentTask[]; errors: string[] }>> {
  try {
    await requireAdmin();
    // 1. Validar autenticación
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }

    // 2. Validar input
    const { bulkUpdateTasksSchema } = await import("@/schemas/content");
    const validatedData = bulkUpdateTasksSchema.parse(input);

    const { taskIds, status, assignedEditorId, assignedCommunityId, priority } = validatedData;

    // 3. Obtener las tareas para validar permisos
    const tasks = await db.contentTask.findMany({
      where: {
        id: { in: taskIds },
      },
      include: {
        client: {
          select: {
            id: true,
            name: true,
            logo: true,
          },
        },
      },
    });

    if (tasks.length === 0) {
      return { success: false, error: "No se encontraron tareas" };
    }

    // 4. Validar permisos: EDITOR solo puede actualizar sus propias tareas
    if (session.user.role === "EDITOR") {
      const hasPermission = tasks.every(
        (task) =>
          task.assignedEditorId === session.user.id ||
          task.assignedCommunityId === session.user.id
      );

      if (!hasPermission) {
        return {
          success: false,
          error: "No tienes permiso para actualizar todas las tareas seleccionadas",
        };
      }
    }

    // 5. Actualizar tareas
    const updated: ContentTask[] = [];
    const errors: string[] = [];

    for (const task of tasks) {
      try {
        const updateData: Record<string, unknown> = {};

        if (status) updateData.status = status;
        if (assignedEditorId !== undefined) updateData.assignedEditorId = assignedEditorId;
        if (assignedCommunityId !== undefined) updateData.assignedCommunityId = assignedCommunityId;
        if (priority) updateData.priority = priority;

        const updatedTask = await db.contentTask.update({
          where: { id: task.id },
          data: updateData,
        });

        updated.push(updatedTask);
      } catch (taskError) {
        errors.push(
          `${task.title}: ${taskError instanceof Error ? taskError.message : "Error desconocido"}`
        );
      }
    }

    // 6. Disparar evento a Pusher para actualizar Kanban
    try {
      await publishContentRefresh();
    } catch (pusherError) {
      console.error("❌ Error al dispara evento Pusher:", pusherError);
    }

    // 7. Notificar a usuarios afectados (si hay reasignación)
    if ((assignedEditorId || assignedCommunityId) && updated.length > 0) {
      try {
        const affectedUserIds = new Set<string>();
        if (assignedEditorId) affectedUserIds.add(assignedEditorId);
        if (assignedCommunityId) affectedUserIds.add(assignedCommunityId);

        if (affectedUserIds.size > 0) {
          await triggerDashboardUpdate(Array.from(affectedUserIds));

          // Notificar a admins sobre bulk update
          const clientNames = [...new Set(tasks.map((t) => t.client?.name))].filter(Boolean);
          const clientSummary = clientNames.length <= 2 
            ? clientNames.join(", ") 
            : `${clientNames[0]} y ${clientNames.length - 1} más`;

          await notifyAdminsWithPush(
            "Tareas actualizadas en lote",
            `${updated.length} tareas cambiarones a estado ${status}${clientSummary ? ` para ${clientSummary}` : ""}`,
            "ADMIN_ALERT",
            "/content"
          );
        }
      } catch (notifyError) {
        console.error("❌ Error al notificar:", notifyError);
      }
    }

    // 8. Revalidar
    revalidatePath("/content");

    return {
      success: errors.length === 0,
      data: { updated, errors },
      error: errors.length ? `${errors.length} tareas no se pudieron actualizar` : undefined,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al actualizar tareas en lote",
    };
  }
}

/**
 * Duplica una tarea de contenido
 */
export async function duplicateTask(id: string): Promise<ApiResponse<ContentTask>> {
  try {
    await requireAdmin();
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }

    // Obtener la tarea original
    const originalTask = await db.contentTask.findUnique({
      where: { id },
      include: { metrics: true },
    });

    if (!originalTask) {
      return { success: false, error: "Tarea no encontrada" };
    }

    // Crear la tarea duplicada con estado IDEA
    const duplicatedTask = await db.contentTask.create({
      data: {
        title: `${originalTask.title} (Copia)`,
        type: originalTask.type,
        status: "IDEA", // Siempre empezar en IDEA
        priority: originalTask.priority,
        postCopy: originalTask.postCopy,
        scriptUrl: originalTask.scriptUrl,
        audioBriefUrl: originalTask.audioBriefUrl,
        // La portada no se copia: el reel nuevo nace con la suya pendiente.
        clientId: originalTask.clientId,
        assignedEditorId: originalTask.assignedEditorId,
        assignedCommunityId: originalTask.assignedCommunityId,
      },
    });

    // Revalidar rutas
    revalidatePath("/content");
    revalidatePath("/");

    // Enviar evento Pusher
    try {
      await publishContentRefresh();
    } catch (pusherError) {
      console.error("❌ Error al enviar evento de Pusher:", pusherError);
    }

    return { success: true, data: duplicatedTask };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al duplicar tarea",
    };
  }
}

/**
 * Actualiza el cliente de una tarea
 */
export async function updateTaskClient(
  taskId: string,
  clientId: string
): Promise<ApiResponse<ContentTask>> {
  try {
    await requireAdmin();
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }

    const updatedTask = await db.contentTask.update({
      where: { id: taskId },
      data: { clientId },
    });

    revalidatePath("/content");
    revalidatePath("/");

    try {
      await publishContentRefresh();
    } catch (pusherError) {
      console.error("❌ Error al enviar evento de Pusher:", pusherError);
    }

    return { success: true, data: updatedTask };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al actualizar cliente",
    };
  }
}

/**
 * Actualiza las notas de una tarea (usando el campo Shoot.notes relacionado)
 * Como ContentTask no tiene campo notes directo, crearemos un campo notes en el frontend
 * y lo guardaremos en el campo postCopy si está vacío, o crearemos un Shoot asociado
 */
export async function updateTaskNotes(
  taskId: string,
  notes: string
): Promise<ApiResponse<void>> {
  try {
    const accessActor = await requireTaskAccess(taskId, { postCopy: notes });
    const session = await auth();
    if (!session?.user) {
      return { success: false, error: "No autenticado" };
    }

    // Por ahora, las notas las añadiremos al campo postCopy si este está vacío
    // O las concatenaremos al final
    const task = await db.contentTask.findUnique({
      where: { id: taskId },
      select: { postCopy: true },
    });

    if (!task) {
      return { success: false, error: "Tarea no encontrada" };
    }

    const updatedPostCopy = task.postCopy 
      ? `${task.postCopy}\n\n--- NOTAS ---\n${notes}`
      : `--- NOTAS ---\n${notes}`;

    await db.contentTask.update({
      where: { id: taskId, AND: [taskScope(accessActor), { status: accessActor.taskStatus }] },
      data: { postCopy: updatedPostCopy },
    });

    revalidatePath("/content");

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al actualizar notas",
    };
  }
}
