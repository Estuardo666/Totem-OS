"use client";

import { useCallback } from "react";
import { useToast } from "@/components/ui/use-toast";
import { COVER_MAX_BYTES } from "@/lib/cover-clipboard";
import { useUploadThing } from "@/lib/uploadthing";

/** Sube la imagen y devuelve su enlace, o null si algo falló (ya avisado). */
export function useCoverUpload() {
  const { toast } = useToast();
  const { startUpload } = useUploadThing("brandAsset");

  return useCallback(async (file: File): Promise<string | null> => {
    const fail = (description: string) => {
      toast({ variant: "destructive", title: "No se subió la portada", description });
      return null;
    };
    if (!file.type.startsWith("image/")) return fail("Ese archivo no es una imagen. Usa PNG, JPG o WebP.");
    if (file.size > COVER_MAX_BYTES) return fail("La imagen pesa más de 16 MB. Expórtala más liviana.");
    try {
      const uploaded = (await startUpload([file]))?.[0];
      return uploaded?.ufsUrl ?? uploaded?.url ?? fail("Revisa tu conexión e inténtalo de nuevo.");
    } catch {
      return fail("Revisa tu conexión e inténtalo de nuevo.");
    }
  }, [startUpload, toast]);
}
