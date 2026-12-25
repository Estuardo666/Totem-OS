"use server";

import { auth } from "@/auth";
import { db } from "@/lib/db";
import type { ApiResponse } from "@/types";
import { currentPeriod, instantWhere, periodRange } from "@/lib/finance-periods";

export type CurrentMonthTaskSummary = {
  totalTasks: number;
  publishedTasks: number;
  reelsCount: number;
  flyerCount: number;
  publishedReelsCount: number;
  publishedFlyerCount: number;
  publishedStoryCount: number;
};

type MonthWhere = ReturnType<typeof instantWhere>;

const currentMonthTaskWhere = (currentMonth: MonthWhere) => ({
  status: {
    notIn: ["PAUSED", "CANCELLED", "REJECTED"],
  },
  OR: [
    {
      scheduledAt: currentMonth,
    },
    {
      scheduledAt: null,
      dueDate: currentMonth,
    },
    {
      scheduledAt: null,
      dueDate: null,
      createdAt: currentMonth,
    },
  ],
});

const publishedThisMonthWhere = (currentMonth: MonthWhere) => ({
  status: "PUBLISHED" as const,
  publishedAt: currentMonth,
});

export async function getCurrentMonthTaskSummary(): Promise<ApiResponse<CurrentMonthTaskSummary>> {
  const session = await auth();

  if (!session?.user) {
    return { success: false, error: "No autenticado" };
  }

  if (session.user.role !== "ADMIN") {
    return { success: false, error: "No autorizado" };
  }

  try {
    const currentMonth = instantWhere(periodRange(currentPeriod()));

    const [totalTasks, publishedTasks, reelsCount, flyerCount, publishedReelsCount, publishedFlyerCount, publishedStoryCount] = await Promise.all([
      db.contentTask.count({
        where: currentMonthTaskWhere(currentMonth),
      }),
      db.contentTask.count({
        where: publishedThisMonthWhere(currentMonth),
      }),
      db.contentTask.count({
        where: {
          ...currentMonthTaskWhere(currentMonth),
          type: "REEL",
        },
      }),
      db.contentTask.count({
        where: {
          ...currentMonthTaskWhere(currentMonth),
          type: "FLYER",
        },
      }),
      db.contentTask.count({
        where: {
          ...publishedThisMonthWhere(currentMonth),
          type: "REEL",
        },
      }),
      db.contentTask.count({
        where: {
          ...publishedThisMonthWhere(currentMonth),
          type: "FLYER",
        },
      }),
      db.contentTask.count({
        where: {
          ...publishedThisMonthWhere(currentMonth),
          type: "STORY",
        },
      }),
    ]);

    return {
      success: true,
      data: {
        totalTasks,
        publishedTasks,
        reelsCount,
        flyerCount,
        publishedReelsCount,
        publishedFlyerCount,
        publishedStoryCount,
      },
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error al obtener métricas del mes actual",
    };
  }
}
