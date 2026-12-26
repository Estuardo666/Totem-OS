/**
 * Acceso con Google, con el NextAuth real, una base en memoria y un Google
 * simulado: solo entra quien ya tiene usuario en Totem.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { browser, csrfToken, hasSession, person, resetAuth, state } from "./fakes/auth-harness.mjs";

const { resolveGoogleUser } = await import("../../src/lib/google-sign-in.ts");

const ISSUER = "https://accounts.google.com";
let profile;

/** Google responde con la identidad de `profile`. El canje es directo, así que Auth.js no comprueba la firma. */
globalThis.fetch = async (input) => {
  const url = String(input.url ?? input);
  if (url.includes("openid-configuration")) {
    return Response.json({
      issuer: ISSUER, authorization_endpoint: `${ISSUER}/o/oauth2/v2/auth`, token_endpoint: "https://oauth2.googleapis.com/token",
      jwks_uri: "https://www.googleapis.com/oauth2/v3/certs", userinfo_endpoint: "https://openidconnect.googleapis.com/v1/userinfo", id_token_signing_alg_values_supported: ["RS256"],
    });
  }
  assert.equal(url, "https://oauth2.googleapis.com/token");
  const now = Math.floor(Date.now() / 1000);
  const part = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
  const claims = { iss: ISSUER, aud: process.env.GOOGLE_CLIENT_ID, iat: now, exp: now + 3600, ...profile };
  return Response.json({ access_token: "a", token_type: "bearer", expires_in: 3600, scope: "openid", id_token: [part({ alg: "RS256" }), part(claims), part("firma")].join(".") });
};

/** "Continuar con Google" y la vuelta desde Google. */
async function signInWithGoogle(identity) {
  profile = { sub: `google-${identity.email}`, name: "Nombre en Google", picture: "https://lh3.googleusercontent.com/a", email_verified: true, ...identity };
  const request = browser();
  const { url } = await (await request("/api/auth/signin/google", { csrfToken: await csrfToken(request) })).json();
  const query = new URLSearchParams({ code: "codigo", iss: ISSUER });
  const oauthState = new URL(url).searchParams.get("state");
  if (oauthState) query.set("state", oauthState);
  const response = await request(`/api/auth/callback/google?${query}`);
  const { user } = (await (await request("/api/auth/session")).json()) ?? {};
  return { entered: hasSession(response), location: response.headers.get("location"), user };
}

beforeEach(() => resetAuth([person("ana", { roleCode: "ADMIN", roleLegacy: "ADMIN" }), person("eva")]));

test("quien ya tiene usuario entra con su cuenta y su rol", async () => {
  const result = await signInWithGoogle({ email: "Ana@Totem.test" });
  assert.equal(result.entered, true);
  assert.deepEqual([result.user.id, result.user.role, result.user.specialty], ["ana", "ADMIN", "Editor"]);
  assert.deepEqual(state.accounts.map((account) => account.userId), ["ana"]);
  // La segunda vez usa el mismo vínculo.
  assert.equal((await signInWithGoogle({ email: "ana@totem.test", sub: "google-Ana@Totem.test" })).entered, true);
  assert.equal(state.accounts.length, 1);
});

test("un correo desconocido no entra ni crea nada", async () => {
  const result = await signInWithGoogle({ email: "cualquiera@gmail.com" });
  assert.equal(result.entered, false);
  assert.match(result.location, /\/sign-in\?error=google-no-access$/);
  assert.equal(result.user, undefined);
  assert.deepEqual([state.users.length, state.accounts.length], [2, 0]);
});

test("un correo que Google no verificó no sirve para entrar como otra persona", async () => {
  const result = await signInWithGoogle({ email: "ana@totem.test", email_verified: false });
  assert.equal(result.entered, false);
  assert.equal(state.accounts.length, 0);
});

test("una cuenta ya vinculada sigue entrando aunque cambie su correo en Totem", async () => {
  await signInWithGoogle({ email: "eva@totem.test" });
  state.users.find((user) => user.id === "eva").email = "eva.nueva@totem.test";
  assert.equal((await signInWithGoogle({ email: "eva@totem.test" })).user.id, "eva");
});

test("si la base falla no se deja pasar a nadie", async (t) => {
  t.mock.method(console, "error", () => {});
  state.fail = true;
  const result = await signInWithGoogle({ email: "ana@totem.test" });
  assert.equal(result.entered, false);
  assert.match(result.location, /^https:\/\/totem\.test\/sign-in\?error=/);
  // También si la base cae a mitad del acceso.
  const account = { provider: "google", providerAccountId: "g", type: "oidc" };
  assert.deepEqual(await resolveGoogleUser({ email: "ana@totem.test" }, account), { error: "google-failed" });
});
