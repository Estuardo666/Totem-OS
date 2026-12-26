"use client";

import type { CSSProperties } from "react";
import { OptimizedAvatar } from "@/components/ui/optimized-avatar";
import { nameInitials } from "@/lib/client-search";

interface ClientAvatarProps {
  name: string;
  logo?: string | null;
  /** Color de marca (#rrggbb) para las iniciales cuando no hay foto. */
  color?: string | null;
  size?: "sm" | "md" | "lg" | number;
  className?: string;
}

/** Negro es el valor por defecto en la base: equivale a "sin color de marca". */
function brandStyle(color: string | null | undefined): CSSProperties | undefined {
  const hex = color?.match(/^#([0-9a-f]{6})$/i)?.[1];
  if (!hex || hex === "000000") return undefined;
  const [red, green, blue] = [0, 2, 4].map((index) => parseInt(hex.slice(index, index + 2), 16));
  const isLight = (red * 299 + green * 587 + blue * 114) / 1000 > 150;
  return { backgroundColor: `#${hex}`, color: isLight ? "#111111" : "#ffffff" };
}

/**
 * Foto del cliente, o sus iniciales mientras carga, si falla o si no tiene.
 * Va siempre junto al nombre, por eso es decorativa para lectores de pantalla.
 */
export function ClientAvatar({ name, logo, color, size = "sm", className }: ClientAvatarProps) {
  return (
    <OptimizedAvatar
      src={logo}
      alt=""
      fallback={nameInitials(name)}
      size={size}
      className={className}
      fallbackStyle={brandStyle(color)}
    />
  );
}
