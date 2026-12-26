/** Portapapeles de imágenes para portadas: leer lo copiado y copiar lo guardado. Solo navegador. */

export const COVER_ACCEPT = "image/png,image/jpeg,image/webp";
export const COVER_MAX_BYTES = 16 * 1024 * 1024;

/** Imagen dentro de un pegado o de un arrastre. */
export function imageFrom(data: DataTransfer | null): File | null {
  return Array.from(data?.files ?? []).find((file) => file.type.startsWith("image/")) ?? null;
}

/** Lo que hay copiado, al pulsar un botón. El navegador puede pedir permiso. */
export async function readClipboardImage(): Promise<File | null> {
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((value) => value.startsWith("image/"));
    if (type) return new File([await item.getType(type)], `portada.${type.split("/")[1]}`, { type });
  }
  return null;
}

/** El portapapeles solo acepta PNG. */
async function toPng(url: string): Promise<Blob> {
  // Por el optimizador de Next la imagen llega del mismo dominio, y el navegador permite copiarla.
  const response = await fetch(`/_next/image?url=${encodeURIComponent(url)}&w=1920&q=90`);
  if (!response.ok) throw new Error("La imagen no está disponible");
  const image = await response.blob();
  if (image.type === "image/png") return image;
  const bitmap = await createImageBitmap(image);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("No se pudo convertir la imagen"))), "image/png"));
}

export async function copyImage(url: string): Promise<void> {
  // Safari exige crear el ClipboardItem dentro del clic, por eso recibe la promesa y no el resultado.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": toPng(url) })]);
}

/** ¿Se está escribiendo en un campo de texto? Ahí Ctrl+C y Ctrl+V siguen siendo del texto. */
export function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !["button", "checkbox", "file", "radio", "submit"].includes(target.type);
}
