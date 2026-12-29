import { useEffect, useRef, useState } from "react";

/**
 * Mientras un popup se cierra, conserva lo que mostraba. Al cerrar, su dato suele
 * pasar a null: sin esto el popup se vacía o desaparece antes de su animación.
 */
export function useWhileClosing<T>(value: T, open: boolean): T {
  const shown = useRef(value);
  useEffect(() => {
    if (open) shown.current = value;
  }, [value, open]);
  return open ? value : shown.current;
}

/** Cambia en cada apertura. Como `key`, cada una empieza de cero sin cortar el cierre. */
export function useOpenCount(open: boolean): number {
  const [count, setCount] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setCount(count + 1);
  }
  return count;
}
