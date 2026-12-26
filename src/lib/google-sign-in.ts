/**
 * Acceso con Google. Totem es interno: Google demuestra quién es la persona,
 * pero solo administración decide quién tiene cuenta. Un correo desconocido no
 * crea nada, y si la base falla no se deja pasar a nadie.
 */
import type { User } from "@prisma/client";
import type { Account } from "next-auth";
import { db } from "@/lib/db";

export type GoogleSignInError = "google-no-access" | "google-failed";

interface GoogleIdentity {
  email: string;
  name?: string | null;
  image?: string | null;
  /** Lo que declara Google. Un correo sin verificar no demuestra ser de esa persona. */
  emailVerified?: boolean | null;
}

export async function resolveGoogleUser(
  identity: GoogleIdentity,
  account: Account,
): Promise<{ user: User } | { error: GoogleSignInError }> {
  if (identity.emailVerified === false) return { error: "google-no-access" };
  try {
    // Primero la cuenta ya vinculada: sigue valiendo aunque en Totem cambie el correo.
    const { provider, providerAccountId, type } = account;
    const link = { provider_providerAccountId: { provider, providerAccountId } };
    const linked = await db.account.findUnique({ where: link, select: { user: true } });
    const known = linked?.user
      ?? await db.user.findFirst({ where: { email: { equals: identity.email, mode: "insensitive" } } });
    if (!known) return { error: "google-no-access" };

    const user = await db.user.update({
      where: { id: known.id },
      data: {
        name: identity.name || known.name,
        image: identity.image || known.image,
        emailVerified: known.emailVerified ?? new Date(),
      },
    });

    // Sin este vínculo, Auth.js rechaza a quien ya tenía contraseña.
    const tokens = {
      type,
      access_token: account.access_token ?? null,
      expires_at: account.expires_at ?? null,
      id_token: account.id_token ?? null,
      refresh_token: account.refresh_token ?? null,
      scope: account.scope ?? null,
      token_type: account.token_type ?? null,
    };
    await db.account.upsert({
      where: link,
      update: tokens,
      create: { ...tokens, provider, providerAccountId, userId: user.id },
    });
    return { user };
  } catch (error) {
    console.error("No se pudo comprobar el acceso con Google:", error instanceof Error ? error.message : "error desconocido");
    return { error: "google-failed" };
  }
}
