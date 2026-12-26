/**
 * Código de un solo uso para iniciar sesión sin contraseña ni Google.
 *
 * Son 6 dígitos que vencen en 10 minutos, sirven una vez y admiten 5 intentos.
 * En la base solo queda su HMAC, en la tabla de verificación de Auth.js. El
 * límite de códigos por cuenta y día hace inviable adivinarlo por fuerza bruta.
 */
import { createHmac, randomInt } from "node:crypto";
import type { User } from "@prisma/client";
import { checkDistributedRateLimit } from "@/lib/api-rate-limiter";
import { db } from "@/lib/db";
import { sendPushNotification } from "@/lib/system-push";

const CODE_LENGTH = 6;
export const LOGIN_CODE_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const identifierFor = (userId: string) => `login-code:${userId}`;

function hashCode(userId: string, code: string): string {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("Falta AUTH_SECRET para los códigos de acceso");
  return createHmac("sha256", secret).update(`login-code:${userId}:${code}`).digest("hex");
}

/** Crea el código de la persona y anula el anterior. */
export async function issueLoginCode(userId: string, now = new Date()): Promise<string> {
  const code = String(randomInt(10 ** CODE_LENGTH)).padStart(CODE_LENGTH, "0");
  const identifier = identifierFor(userId);
  await db.$transaction([
    db.verificationToken.deleteMany({ where: { identifier } }),
    db.verificationToken.create({
      data: { identifier, token: hashCode(userId, code), expires: new Date(now.getTime() + LOGIN_CODE_MINUTES * MINUTE_MS) },
    }),
  ]);
  return code;
}

/** Devuelve la cuenta si el código es válido, y lo gasta. */
export async function consumeLoginCode(email: string, input: string, now = new Date()): Promise<User | null> {
  const code = input.replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return null;
  const user = await db.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!user) return null;

  const identifier = identifierFor(user.id);
  const current = await db.verificationToken.findFirst({
    where: { identifier, expires: { gt: now } },
    orderBy: { expires: "desc" },
  });
  if (!current) return null;

  // El intento se cuenta antes de comparar: en paralelo tampoco se pasa del límite.
  const attempt = await checkDistributedRateLimit({
    bucket: "login-code-attempt", identifier: current.token, limit: MAX_ATTEMPTS, windowMs: DAY_MS,
  });
  if (!attempt.allowed) {
    await db.verificationToken.deleteMany({ where: { identifier } });
    return null;
  }

  // Borrar y comprobar es una sola operación: dos envíos a la vez no entran los dos.
  const used = await db.verificationToken.deleteMany({
    where: { identifier, token: hashCode(user.id, code), expires: { gt: now } },
  });
  return used.count === 1 ? user : null;
}

/** ¿Hay remitente de correo? Sin él, el código solo llega a dispositivos con Totem. */
export function canEmailLoginCodes(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.LOGIN_EMAIL_FROM);
}

async function emailLoginCode(to: string, code: string): Promise<void> {
  const { Resend } = await import("resend");
  const { error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
    from: process.env.LOGIN_EMAIL_FROM!,
    to,
    subject: `${code} es tu código para entrar a Totem OS`,
    text: `Tu código para entrar a Totem OS es ${code}.\n\nVence en ${LOGIN_CODE_MINUTES} minutos y sirve una sola vez. Si no lo pediste, ignora este correo y no lo compartas con nadie.`,
  });
  if (error) throw new Error(error.message);
}

/**
 * Envía un código nuevo a la cuenta, si existe: a los dispositivos donde ya usa
 * Totem y a su correo. Se ejecuta tras responder, para que ni el mensaje ni el
 * tiempo de respuesta revelen qué correos tienen cuenta.
 */
export async function sendLoginCode(email: string): Promise<void> {
  const user = await db.user.findUnique({ where: { email }, select: { id: true, email: true } });
  if (!user) return;
  const code = await issueLoginCode(user.id);
  const results = await Promise.allSettled([
    sendPushNotification({
      title: `${code.slice(0, 3)} ${code.slice(3)} es tu código de acceso`,
      message: `Vence en ${LOGIN_CODE_MINUTES} minutos. Si no lo pediste, no lo compartas.`,
      userIds: [user.id],
    }),
    canEmailLoginCodes() ? emailLoginCode(user.email, code) : null,
  ]);
  // Solo el motivo: nunca el código ni el correo.
  for (const result of results) {
    if (result.status === "rejected") console.error("No se envió el código de acceso:", result.reason instanceof Error ? result.reason.message : "error desconocido");
  }
}
