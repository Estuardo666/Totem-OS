/**
 * Deja un trabajo secundario (avisos, push, tiempo real) para después de
 * responder, sin que quien guardó tenga que esperarlo.
 *
 * Vercel mantiene viva la función hasta que termina. Fuera de una petición de
 * Next (worker, scripts, pruebas) no existe ese "después": se ejecuta y se
 * espera aquí mismo. Un fallo se registra y nunca afecta a lo ya guardado.
 */
export async function runAfterResponse(label: string, work: () => Promise<unknown>): Promise<void> {
  const run = async () => {
    try {
      await work();
    } catch (error) {
      console.error(`Error en tarea posterior a la respuesta (${label}):`, error);
    }
  };

  try {
    const { after } = await import("next/server");
    after(run);
  } catch {
    await run();
  }
}
