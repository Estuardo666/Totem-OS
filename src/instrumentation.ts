/**
 * Fija la zona horaria del proceso Node a la del negocio (Ecuador).
 * Vercel ejecuta en UTC, y gran parte de la lógica mensual usa
 * `new Date(y, m, 1)` / `getMonth()` (hora local del proceso). Sin esto, el
 * último día de cada mes desde las 19:00 el servidor calcula el mes siguiente.
 * Node reinicia su caché de zona horaria al asignar `process.env.TZ`.
 */
export function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    process.env.TZ = "America/Guayaquil";
  }
}
