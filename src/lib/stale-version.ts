/**
 * Cada despliegue cambia los identificadores de las acciones y los archivos de la
 * app. Una pestaña abierta desde antes sigue pidiendo los viejos, y falla.
 */
const STALE_VERSION = /Server Action .* was not found on the server|Failed to find Server Action|ChunkLoadError|Loading (CSS )?chunk .* failed|Failed to fetch dynamically imported module/i;

export function isStaleVersionError(error: unknown): boolean {
  return error instanceof Error && STALE_VERSION.test(`${error.name}: ${error.message}`);
}

export const STALE_VERSION_MESSAGE = "Hay una versión nueva de Totem. Recarga la página y vuelve a intentarlo.";

const RELOAD_KEY = "totem-stale-reload";
const RELOAD_PAUSE_MS = 60_000;

/** ¿Toca recargar sola? Una vez por minuto como mucho: si no se arregla, se muestra el error. */
export function claimStaleReload(storage: Pick<Storage, "getItem" | "setItem">, now: number): boolean {
  try {
    if (now - Number(storage.getItem(RELOAD_KEY) ?? 0) < RELOAD_PAUSE_MS) return false;
    storage.setItem(RELOAD_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}
