"use client";

import * as React from "react";

const EXIT_MS = 100;

/**
 * Animación de salida para lo que se desmonta de golpe: el Select de Radix no la
 * admite, y el selector de clientes debe devolver los clics al instante. Va dentro
 * del contenido; al desmontarse deja una copia inerte que se desvanece.
 */
export function ExitGhost() {
  const marker = React.useRef<HTMLSpanElement>(null);
  const ghost = React.useRef<HTMLElement | null>(null);

  React.useLayoutEffect(() => {
    // En desarrollo React desmonta y vuelve a montar al abrir: esa copia sobra.
    ghost.current?.remove();
    // El contenedor que coloca Radix es fijo y cuelga directamente del portal.
    let layer: HTMLElement | null = marker.current;
    while (layer && layer.style.position !== "fixed") layer = layer.parentElement;

    return () => {
      const content = layer?.firstElementChild;
      if (!layer?.isConnected || !layer.parentElement || !content) return;

      const copy = layer.cloneNode(true) as HTMLElement;
      copy.inert = true;
      copy.setAttribute("aria-hidden", "true");
      copy.dataset.exitGhost = "";
      copy.style.pointerEvents = "none";
      for (const node of [copy, ...copy.querySelectorAll("*")]) {
        for (const name of ["id", "role", "data-radix-popper-content-wrapper"]) node.removeAttribute(name);
      }
      (copy.firstElementChild as HTMLElement).style.setProperty("animation", `scaleOut ${EXIT_MS}ms ease-out forwards`, "important");
      layer.parentElement.append(copy);

      // La copia nace sin desplazar: la lista debe seguir donde estaba.
      const originals = layer.querySelectorAll("*");
      copy.querySelectorAll("*").forEach((node, index) => {
        if (originals[index].scrollTop) node.scrollTop = originals[index].scrollTop;
      });

      ghost.current = copy;
      setTimeout(() => copy.remove(), EXIT_MS);
    };
  }, []);

  return <span ref={marker} hidden />;
}
