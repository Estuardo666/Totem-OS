/**
 * Avatar con next/image: descarga la foto al tamaño en que se ve.
 *
 * Nunca queda vacío: las iniciales están desde el primer momento y la foto las
 * cubre cuando termina de cargar. Si la foto falla, las iniciales se quedan.
 */

"use client";

import * as React from "react";
import Image from "next/image";
import { cn } from "@/lib/utils";

interface OptimizedAvatarProps {
  src?: string | null;
  alt: string;
  fallback?: string;
  /** Tamaño con nombre o lado en píxeles. */
  size?: "sm" | "md" | "lg" | number;
  priority?: boolean;
  className?: string;
  /** Color de fondo y texto de las iniciales; por defecto, el tono del tema. */
  fallbackStyle?: React.CSSProperties;
}

const sizeMap = { sm: 24, md: 32, lg: 40 };

/** Dominios de `images.remotePatterns` (next.config.ts); el resto se sirve tal cual. */
const OPTIMIZABLE_HOST =
  /(^|\.)(utfs\.io|ufs\.sh|googleusercontent\.com|ggpht\.com|supabase\.co)$|^avatars\.githubusercontent\.com$|^avatar\.vercel\.sh$/;

export function canOptimize(src: string) {
  if (src.startsWith("/")) return true;
  try {
    return OPTIMIZABLE_HOST.test(new URL(src).hostname);
  } catch {
    return false;
  }
}

export const OptimizedAvatar = React.memo(function OptimizedAvatar({
  src,
  alt,
  fallback,
  size = "md",
  priority = false,
  className,
  fallbackStyle,
}: OptimizedAvatarProps) {
  const pixels = typeof size === "number" ? size : sizeMap[size];
  // El estado va ligado a la foto: si cambia la foto, se empieza de cero.
  const [photo, setPhoto] = React.useState<{ src: string; state: "loaded" | "original" | "failed" } | null>(null);
  const state = photo && photo.src === src ? photo.state : null;
  const [originalLoaded, setOriginalLoaded] = React.useState<string | null>(null);
  const loaded = state === "loaded" || (state === "original" && originalLoaded === src);
  const unoptimized = Boolean(src) && (state === "original" || !canOptimize(src!));

  return (
    <span
      className={cn("relative inline-flex shrink-0 overflow-hidden rounded-avatar", className)}
      style={{ width: pixels, height: pixels }}
    >
      {!loaded && (
        <span
          aria-hidden
          data-avatar-initials
          className="flex h-full w-full items-center justify-center bg-primary/[0.12] font-semibold leading-none text-primary"
          style={{ fontSize: Math.max(9, Math.round(pixels * 0.38)), ...fallbackStyle }}
        >
          {fallback}
        </span>
      )}
      {src && state !== "failed" && (
        <Image
          key={`${src}${unoptimized}`}
          src={src}
          alt={alt}
          width={pixels}
          height={pixels}
          priority={priority}
          unoptimized={unoptimized}
          className={cn("absolute inset-0 h-full w-full object-cover", !loaded && "opacity-0")}
          onLoad={() => {
            if (state === "original") setOriginalLoaded(src);
            else setPhoto({ src, state: "loaded" });
          }}
          // Si el optimizador la rechaza (p. ej. un SVG), se intenta el archivo original.
          onError={() => setPhoto({ src, state: unoptimized ? "failed" : "original" })}
        />
      )}
    </span>
  );
});
