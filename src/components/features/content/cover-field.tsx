"use client";

import { useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { canOptimize } from "@/components/ui/optimized-avatar";
import { useToast } from "@/components/ui/use-toast";
import { copyImage, COVER_ACCEPT, imageFrom, isTextField, readClipboardImage } from "@/lib/cover-clipboard";
import { cn } from "@/lib/utils";
import { useCoverUpload } from "./use-cover-upload";

interface CoverFieldProps {
  image: string | null;
  /** Guarda el enlace, o null al quitarla. Devuelve false si no se guardó. */
  onChange: (image: string | null) => boolean | Promise<boolean>;
  disabled?: boolean;
  /** Estado y entrega, bajo el título. */
  hint?: React.ReactNode;
  /** Controles propios de quien lo usa, bajo los botones. */
  children?: React.ReactNode;
}

/**
 * Portada: pegar, soltar o elegir la imagen, y copiarla de vuelta. Mientras está
 * en pantalla, Ctrl+V y Ctrl+C funcionan en toda la ventana sin enfocar nada;
 * dentro de un campo de texto siguen siendo del texto.
 */
export function CoverField({ image, onChange, disabled = false, hint, children }: CoverFieldProps) {
  const { toast } = useToast();
  const upload = useCoverUpload();
  const titleId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [status, setStatus] = useState("");
  const [broken, setBroken] = useState<string | null>(null);
  const isBusy = preview !== null;
  const shown = preview ?? (image && broken !== image ? image : null);

  const save = async (file: File) => {
    if (disabled || isBusy) return;
    const localUrl = URL.createObjectURL(file);
    setPreview(localUrl);
    setStatus("Subiendo portada");
    const url = await upload(file);
    const saved = url !== null && await onChange(url);
    setPreview(null);
    URL.revokeObjectURL(localUrl);
    setStatus(saved ? "Portada guardada" : "La portada no se guardó");
  };

  const paste = async () => {
    try {
      const file = await readClipboardImage();
      if (file) return void await save(file);
      toast({ title: "No hay una imagen copiada", description: "Copia la imagen y vuelve a pulsar Pegar." });
    } catch {
      toast({ variant: "destructive", title: "El navegador no dejó pegar", description: "Usa Ctrl+V o sube la imagen." });
    }
  };

  const copy = async () => {
    if (!image) return;
    try {
      await copyImage(image);
      setStatus("Portada copiada");
      toast({ title: "Portada copiada", description: "Pégala donde la necesites." });
    } catch {
      toast({ variant: "destructive", title: "No se pudo copiar", description: "Abre la imagen y cópiala desde ahí." });
    }
  };

  // Los avisos del documento se registran una vez y siempre leen lo último.
  const latest = useRef({ save, copy, onChange, image, disabled, isBusy });
  useEffect(() => {
    latest.current = { save, copy, onChange, image, disabled, isBusy };
  });

  useEffect(() => {
    const isHidden = () => !rootRef.current || rootRef.current.getClientRects().length === 0;

    const onPaste = (event: ClipboardEvent) => {
      const state = latest.current;
      if (event.defaultPrevented || state.disabled || state.isBusy || isHidden()) return;
      const file = imageFrom(event.clipboardData);
      const text = event.clipboardData?.getData("text/plain").trim() ?? "";
      if (file && !(text && isTextField(event.target))) {
        event.preventDefault();
        void state.save(file);
      } else if (!file && /^https:\/\/\S+$/.test(text) && rootRef.current!.contains(event.target as Node)) {
        // Un enlace a la imagen, por ejemplo de Drive, solo si se pega aquí.
        event.preventDefault();
        void state.onChange(text);
      }
    };
    const onCopy = (event: ClipboardEvent) => {
      const state = latest.current;
      if (event.defaultPrevented || !state.image || isHidden() || isTextField(event.target)) return;
      if (!window.getSelection()?.isCollapsed) return;
      event.preventDefault();
      void state.copy();
    };
    document.addEventListener("paste", onPaste);
    document.addEventListener("copy", onCopy);
    return () => {
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("copy", onCopy);
    };
  }, []);

  const slotClass = "relative flex aspect-[9/16] w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-primary/[0.08] text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-28";

  return (
    <section
      ref={rootRef}
      aria-labelledby={titleId}
      aria-busy={isBusy}
      onDragOver={(event) => {
        if (disabled || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDragging(false);
      }}
      onDrop={(event) => {
        setIsDragging(false);
        const file = imageFrom(event.dataTransfer);
        if (disabled || !file) return;
        event.preventDefault();
        void save(file);
      }}
      className={cn("flex gap-4 rounded-xl bg-card p-3 transition-colors duration-200 sm:p-4", isDragging && "bg-primary/[0.12]")}
    >
      {shown ? (
        <a href={image ?? undefined} target="_blank" rel="noopener noreferrer" aria-label="Abrir la portada en grande" className={slotClass}>
          <Image
            src={shown}
            alt="Portada"
            fill
            sizes="112px"
            unoptimized={preview !== null || !canOptimize(shown)}
            onError={() => setBroken(shown)}
            className={cn("object-cover transition-opacity duration-200", isBusy && "opacity-50")}
          />
          {isBusy && <Loader2 className="relative size-5 animate-spin text-foreground" aria-hidden />}
        </a>
      ) : image ? (
        <a href={image} target="_blank" rel="noopener noreferrer" className={cn(slotClass, "px-2 text-center font-medium text-primary")}>
          Abrir enlace
        </a>
      ) : (
        <button type="button" disabled={disabled} onClick={() => fileRef.current?.click()} data-pressable="" className={cn(slotClass, "hover:bg-primary/[0.14]")}>
          {isDragging ? "Suelta aquí" : "Elegir"}
          <span className="sr-only"> imagen de portada</span>
        </button>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <h3 id={titleId} className="text-base font-semibold">Portada</h3>
        {hint && <div className="text-sm text-muted-foreground">{hint}</div>}
        {!disabled && (
          <>
            <div className="mt-3 flex flex-wrap gap-2">
              {image ? (
                <>
                  <Button type="button" size="sm" className="h-11 sm:h-9" disabled={isBusy} onClick={copy}>Copiar</Button>
                  <Button type="button" variant="outline" size="sm" className="h-11 sm:h-9" disabled={isBusy} onClick={() => fileRef.current?.click()}>Cambiar</Button>
                  <Button type="button" variant="ghost" size="sm" className="h-11 sm:h-9" disabled={isBusy} onClick={() => void onChange(null)}>Quitar</Button>
                </>
              ) : (
                <>
                  <Button type="button" size="sm" className="h-11 sm:h-9" disabled={isBusy} onClick={paste}>{isBusy ? "Subiendo…" : "Pegar"}</Button>
                  <Button type="button" variant="outline" size="sm" className="h-11 sm:h-9" disabled={isBusy} onClick={() => fileRef.current?.click()}>Subir imagen</Button>
                </>
              )}
            </div>
            <p className="mt-2 text-xs text-muted-foreground [@media(hover:none)]:hidden">
              {image ? "Ctrl+C la copia y Ctrl+V la reemplaza." : "También puedes copiar la imagen y pulsar Ctrl+V, o arrastrarla aquí."}
            </p>
          </>
        )}
        {children && <div className="mt-auto pt-3">{children}</div>}
      </div>

      <input
        ref={fileRef}
        type="file"
        accept={COVER_ACCEPT}
        className="hidden"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Se limpia para poder elegir otra vez el mismo archivo.
          event.target.value = "";
          if (file) void save(file);
        }}
      />
      <p role="status" className="sr-only">{status}</p>
    </section>
  );
}
