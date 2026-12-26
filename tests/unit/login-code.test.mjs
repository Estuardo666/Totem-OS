/**
 * Acceso con código, con el NextAuth real y una base en memoria: pedirlo,
 * entrar una vez y los intentos que no deben entrar.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { browser, csrfToken, hasSession, ORIGIN, person, resetAuth, state } from "./fakes/auth-harness.mjs";

const { requestLoginCode } = await import("../../src/actions/login-code-actions.ts");
const { consumeLoginCode, issueLoginCode } = await import("../../src/lib/login-code.ts");
const { isInAppBrowser, safeCallbackPath, signInErrorMessage } = await import("../../src/lib/sign-in-context.ts");

const ana = person("ana");

/** El mismo recorrido que hace `signIn("login-code")` en el navegador. */
async function signIn(email, code) {
  const request = browser();
  return hasSession(await request("/api/auth/callback/login-code", { email, code, csrfToken: await csrfToken(request), callbackUrl: ORIGIN }));
}
const sentCode = () => state.pushes.at(-1).title.replace(/\D/g, "");
const other = (code) => (code === "000000" ? "111111" : "000000");

beforeEach(() => resetAuth([ana]));

test("el código llega por push y abre una sesión una sola vez", async () => {
  assert.deepEqual(await requestLoginCode(" ANA@totem.test "), { success: true, data: { byEmail: false } });
  assert.deepEqual(state.pushes[0].userIds, ["ana"]);
  const code = sentCode();
  assert.match(code, /^\d{6}$/);
  assert.ok(!JSON.stringify(state.tokens).includes(code), "la base no guarda el código");

  assert.equal(await signIn("Ana@Totem.test", `${code.slice(0, 3)} ${code.slice(3)}`), true);
  assert.equal(await signIn(ana.email, code), false);
});

test("un correo sin cuenta recibe la misma respuesta y no genera nada", async () => {
  assert.deepEqual(await requestLoginCode("nadie@totem.test"), await requestLoginCode(ana.email));
  assert.equal(state.pushes.length, 1);
  assert.equal(await signIn("nadie@totem.test", sentCode()), false);
  assert.equal((await requestLoginCode("no-es-un-correo")).success, false);
});

test("cinco intentos fallidos anulan el código, aunque después se acierte", async () => {
  const code = await issueLoginCode("ana");
  for (let attempt = 0; attempt < 5; attempt += 1) assert.equal(await consumeLoginCode(ana.email, other(code)), null);
  assert.equal(await consumeLoginCode(ana.email, code), null);
  assert.equal(state.tokens.length, 0);
});

test("el código vence, y pedir otro anula el anterior", async () => {
  const now = new Date("2026-12-26T12:00:00Z");
  const expired = await issueLoginCode("ana", now);
  assert.equal(await consumeLoginCode(ana.email, expired, new Date(now.getTime() + 10 * 60_000)), null);

  const first = await issueLoginCode("ana");
  let second = await issueLoginCode("ana");
  while (second === first) second = await issueLoginCode("ana");
  assert.equal(await consumeLoginCode(ana.email, first), null);
  assert.equal((await consumeLoginCode(ana.email, second))?.id, "ana");
});

test("dos envíos a la vez no abren dos sesiones", async () => {
  const code = await issueLoginCode("ana");
  const results = await Promise.all([consumeLoginCode(ana.email, code), consumeLoginCode(ana.email, code)]);
  assert.equal(results.filter(Boolean).length, 1);
});

test("los límites frenan pedir y probar códigos en serie", async () => {
  for (let index = 0; index < 5; index += 1) {
    state.ip = `203.0.113.${index + 10}`;
    assert.equal((await requestLoginCode(ana.email)).success, true);
  }
  state.ip = "203.0.113.99";
  assert.match((await requestLoginCode(ana.email)).error, /muchos códigos/);
  assert.equal(state.pushes.length, 5);

  const code = await issueLoginCode("ana");
  for (let index = 0; index < 30; index += 1) await signIn("nadie@totem.test", "000000");
  assert.equal(await signIn(ana.email, code), false);
  state.ip = "198.51.100.7";
  assert.equal(await signIn(ana.email, code), true);
});

test("si no se puede contar los intentos, no entra nadie", async (t) => {
  const code = await issueLoginCode("ana");
  t.mock.method(console, "error", () => {});
  t.mock.method(state.db, "$queryRaw", async () => { throw new Error("sin base"); });
  assert.equal(await signIn(ana.email, code), false);
  assert.equal((await requestLoginCode(ana.email)).success, false);
});

test("tras entrar solo se va a rutas propias", () => {
  assert.equal(safeCallbackPath("/content?task=1#a"), "/content?task=1#a");
  for (const value of [undefined, "", "https://malo.test/x", "//malo.test", "/\\malo.test", "javascript:alert(1)", "http://["]) {
    assert.equal(safeCallbackPath(value), "/", String(value));
  }
});

test("un acceso fallido explica el motivo sin mostrar el código", () => {
  assert.equal(signInErrorMessage(undefined), null);
  assert.match(signInErrorMessage("google-no-access"), /no tiene acceso/);
  assert.equal(signInErrorMessage("<script>"), "No se pudo iniciar sesión. Inténtalo de nuevo.");
});

test("reconoce los navegadores internos donde Google no deja entrar", () => {
  const chrome = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
  const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1";
  assert.equal(isInAppBrowser(chrome), false);
  assert.equal(isInAppBrowser(safari), false);
  assert.equal(isInAppBrowser(chrome.replace("Pixel 8)", "Pixel 8; wv)")), true);
  assert.equal(isInAppBrowser(`${safari} Instagram 400.0.0`), true);
  assert.equal(isInAppBrowser(`${safari} [FBAN/FBIOS;FBAV/500.0]`), true);
});
