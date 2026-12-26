import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron-auth";
import { sendCoverReminders } from "@/lib/cover-reminders";

/** Vercel: { "path": "/api/cron/cover-reminders", "schedule": "0 13 * * *" } (08:00 en Ecuador). */
export async function POST(request: NextRequest) {
  if (!isAuthorizedCron(request)) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  try {
    return NextResponse.json({ success: true, data: await sendCoverReminders() });
  } catch (error) {
    console.error("Error al enviar el aviso de portadas:", error);
    return NextResponse.json({ success: false, error: "No se pudo enviar el aviso de portadas" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return POST(request);
}
