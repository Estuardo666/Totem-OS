/**
 * Acceso con código, con el NextAuth real y una base en memoria: pedirlo,
 * entrar una vez y los intentos que no deben entrar.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.AUTH_SECRET = randomBytes(32).toString("hex");
process.env.GOOGLE_CLIENT_ID = "x";
process.env.GOOGLE_CLIENT_SECRET = "x";
delete process.env.RESEND_API_KEY;

const ana = {
  id: "ana", email: "ana@totem.test", name: "Ana", image: null, password: null, roleCode: "EDITOR", roleLegacy: "EDITOR",
  specialty: "Editor", primaryColor: "#3b82f6", themeId: "default", catppuccinAccent: "mauve", emailVerified: null,
};
const state = (globalThis.__login = { tokens: [], buckets: new Map(), pushes: [], ip: "203.0.113.1" });
const matches = (where) => (row) =>
  row.identifier === where.identifier && (!where.token || row.token === where.token) && (!where.expires || row.expires > where.expires.gt);
state.db = {
  user: { findUnique: async ({ where }) => (where.email === ana.email || where.id === ana.id ? ana : null) },
  verificationToken: {
    create: async ({ data }) => void state.tokens.push(data),
    findFirst: async ({ where }) => state.tokens.find(matches(where)) ?? null,
    deleteMany: async ({ where }) => {
      const kept = state.tokens.filter((row) => !matches(where)(row));
      const count = state.tokens.length - kept.length;
      state.tokens = kept;
      return { count };
    },
  },
  $transaction: (work) => Promise.all(work),
  // El contador del límite: valores en el orden del INSERT (id, bucket, hash, ventana...).
  $queryRaw: async ({ values }) => {
    const key = values.slice(1, 4).join("|");
    state.buckets.set(key, (state.buckets.get(key) ?? 0) + 1);
    return [{ count: state.buckets.get(key) }];
  },
  $executeRaw: async () => 0,
};

const fake = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const FAKES = new Map([
  ["@/lib/db", fake("export const db = globalThis.__login.db;")],
  ["./db.ts", fake("export const db = globalThis.__login.db;")],
  ["@/lib/system-push", fake("export const sendPushNotification = async (push) => { globalThis.__login.pushes.push(push); return { success: true }; };")],
  ["next/headers", fake("export const headers = async () => new Headers({ 'x-forwarded-for': globalThis.__login.ip }); export const cookies = async () => ({});")],
  ["@/lib/after-response", fake("export const runAfterResponse = async (label, work) => { await work(); };")],
]);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (FAKES.has(specifier)) return nextResolve(FAKES.get(specifier), context);
    if (/^next\/(server|navigation|cache)$/.test(specifier)) return nextResolve(`${specifier}.js`, context);
    if (specifier.startsWith("@/") || (specifier.startsWith(".") && context.parentURL?.includes("/src/"))) {
      const base = specifier.startsWith("@/") ? new URL(`../../src/${specifier.slice(2)}`, import.meta.url) : new URL(specifier, context.parentURL);
      for (const path of [fileURLToPath(base), `${fileURLToPath(base)}.ts`]) {
        if (existsSync(path) && path.endsWith(".ts")) return nextResolve(pathToFileURL(path).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

// NextAuth registra cada acceso rechazado, y aquí casi todos deben serlo.
const logError = console.error;
console.error = (...args) => (String(args[0]).includes("[auth][") ? undefined : logError(...args));

const { NextRequest } = await import("next/server.js");
const { handlers } = await import("../../src/auth.ts");
const { requestLoginCode } = await import("../../src/actions/login-code-actions.ts");
const { consumeLoginCode, issueLoginCode } = await import("../../src/lib/login-code.ts");
const { isInAppBrowser, safeCallbackPath } = await import("../../src/lib/sign-in-context.ts");

const ORIGIN = "https://totem.test";
/** El mismo recorrido que hace `signIn("login-code")` en el navegador. */
async function signIn(email, code) {
  const csrf = await handlers.GET(new NextRequest(`${ORIGIN}/api/auth/csrf`));
  const cookie = csrf.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  const response = await handlers.POST(new NextRequest(`${ORIGIN}/api/auth/callback/login-code`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-auth-return-redirect": "1", "x-forwarded-for": state.ip, cookie },
    body: new URLSearchParams({ email, code, csrfToken: (await csrf.json()).csrfToken, callbackUrl: ORIGIN }),
  }));
  return response.headers.getSetCookie().some((item) => /session-token=[^;]{20,}/.test(item));
}
const sentCode = () => state.pushes.at(-1).title.replace(/\D/g, "");
const other = (code) => (code === "000000" ? "111111" : "000000");

beforeEach(() => {
  state.tokens = [];
  state.pushes = [];
  state.buckets.clear();
  state.ip = "203.0.113.1";
});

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

test("reconoce los navegadores internos donde Google no deja entrar", () => {
  const chrome = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
  const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1";
  assert.equal(isInAppBrowser(chrome), false);
  assert.equal(isInAppBrowser(safari), false);
  assert.equal(isInAppBrowser(chrome.replace("Pixel 8)", "Pixel 8; wv)")), true);
  assert.equal(isInAppBrowser(`${safari} Instagram 400.0.0`), true);
  assert.equal(isInAppBrowser(`${safari} [FBAN/FBIOS;FBAV/500.0]`), true);
});
