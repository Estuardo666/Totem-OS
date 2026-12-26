/** Decisiones de la pantalla de acceso, sin red ni navegador. */

/**
 * Destino tras iniciar sesión. Viene de la URL, así que solo se aceptan rutas
 * propias: un enlace externo o `javascript:` llevaría la sesión a otro sitio.
 */
export function safeCallbackPath(value: string | null | undefined): string {
  const base = "https://totem.invalid";
  try {
    const url = new URL(value || "/", base);
    return url.origin === base ? `${url.pathname}${url.search}${url.hash}` : "/";
  } catch {
    return "/";
  }
}

/** Navegadores dentro de otra app: Google bloquea ahí su inicio de sesión. */
const IN_APP_BROWSER =
  /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|TikTok|musical_ly|BytedanceWebview|LinkedInApp|Snapchat|Pinterest|Telegram|; wv\)/i;

export function isInAppBrowser(userAgent: string): boolean {
  return IN_APP_BROWSER.test(userAgent);
}

const SIGN_IN_ERRORS: Record<string, string> = {
  "google-no-access": "Esa cuenta de Google no tiene acceso a Totem. Pide a administración que te agregue con ese correo, o entra con otra cuenta.",
  "google-failed": "No se pudo comprobar tu cuenta de Google. Inténtalo de nuevo.",
};

/** Mensaje para el `?error=` con que vuelve un acceso fallido. */
export function signInErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  return SIGN_IN_ERRORS[code] ?? "No se pudo iniciar sesión. Inténtalo de nuevo.";
}
