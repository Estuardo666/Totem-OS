/**
 * Permite importar los servicios y acciones reales de `src/` desde Node:
 * resuelve el alias `@/`, sustituye solo la sesión y la caché de Next, y simula
 * la fecha sin tocar el reloj del sistema.
 */
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";

const FAKES = new Map([
  ["@/auth", new URL("./fakes/auth-session.mjs", import.meta.url).href],
  ["next/cache", new URL("./fakes/next-cache.mjs", import.meta.url).href],
  ["server-only", "data:text/javascript,"],
  // Avisos en tiempo real y push: nunca salen de la prueba.
  ["@/lib/pusher", "data:text/javascript,export const pusherServer = { trigger: async () => ({}) };"],
  ["@/lib/system-push", "data:text/javascript,export const sendPushNotification = async () => ({ success: true });"],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const fake = FAKES.get(specifier.replace(/^\.\/(pusher|system-push)(\.ts)?$/, "@/lib/$1"));
    if (fake) return nextResolve(fake, context);

    let url;
    if (specifier.startsWith("@/")) url = new URL(`../../src/${specifier.slice(2)}`, import.meta.url);
    else if (specifier.startsWith(".") && context.parentURL?.includes("/src/")) url = new URL(specifier, context.parentURL);
    if (url?.protocol === "file:") {
      const path = fileURLToPath(url);
      for (const candidate of [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`]) {
        if (existsSync(candidate) && /\.tsx?$/.test(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

/**
 * Los `@default(now())` los calcula el motor de Prisma con el reloj real. Aquí
 * se completan con la fecha simulada, para que cada registro nazca en su día.
 */
const nowFields = new Map(
  Prisma.dmmf.datamodel.models.map((model) => [
    model.name,
    model.fields.filter((field) => field.default?.name === "now").map((field) => field.name),
  ])
);
const withSimulatedDefaults = (model, data) => ({
  ...Object.fromEntries(nowFields.get(model).map((field) => [field, new Date()])),
  ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)),
});

// `@/lib/db` reutiliza este cliente global si ya existe.
export const prisma = new PrismaClient().$extends({
  query: {
    $allModels: {
      create: ({ model, args, query }) => query({ ...args, data: withSimulatedDefaults(model, args.data) }),
      createMany: ({ model, args, query }) =>
        query({ ...args, data: [args.data].flat().map((row) => withSimulatedDefaults(model, row)) }),
    },
  },
});
globalThis.prisma = prisma;

/** Zonas horarias del proceso en las que el resultado debe ser idéntico. */
export const PROCESS_TIME_ZONES = ["UTC", "America/Guayaquil", "America/New_York", "Europe/Madrid"];

/** Instante a partir de una hora de pared de Ecuador: ec("2026-12-31 23:59:59.999"). */
export function ec(wallTime) {
  return new Date(`${wallTime.replace(" ", "T")}-05:00`);
}

let mocked = false;

/** Fija la fecha del proceso. Los temporizadores siguen siendo reales. */
export function setNow(date) {
  if (mocked) mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: date });
  mocked = true;
}

export function restoreClock() {
  if (mocked) mock.timers.reset();
  mocked = false;
}
