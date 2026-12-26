"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { runAfterResponse } from "@/lib/after-response";
import { checkRouteRateLimit, getClientIP } from "@/lib/api-rate-limiter";
import { canEmailLoginCodes, sendLoginCode } from "@/lib/login-code";
import type { ApiResponse } from "@/types";

const MINUTE_MS = 60 * 1000;
const emailSchema = z.string().trim().toLowerCase().max(254).email();

/**
 * Pide un código de acceso. Es pública: responde igual exista o no la cuenta, y
 * los límites se aplican al correo escrito, no a la cuenta encontrada.
 */
export async function requestLoginCode(input: string): Promise<ApiResponse<{ byEmail: boolean }>> {
  const parsed = emailSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "Escribe un correo válido." };
  const email = parsed.data;

  const limits = [
    { bucket: "login-code-ip", identifier: getClientIP({ headers: await headers() }), limit: 10, windowMs: 15 * MINUTE_MS },
    { bucket: "login-code-hour", identifier: email, limit: 5, windowMs: 60 * MINUTE_MS },
    { bucket: "login-code-day", identifier: email, limit: 10, windowMs: 24 * 60 * MINUTE_MS },
  ];
  for (const limit of limits) {
    const result = await checkRouteRateLimit(limit);
    if (!result) return { success: false, error: "No se pudo enviar el código. Inténtalo de nuevo." };
    if (!result.allowed) return { success: false, error: "Pediste muchos códigos. Espera un rato o entra con tu contraseña." };
  }

  await runAfterResponse("código de acceso", () => sendLoginCode(email));
  return { success: true, data: { byEmail: canEmailLoginCodes() } };
}
