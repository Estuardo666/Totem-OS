/**
 * Carga el NextAuth real de `src/auth.ts` sobre una base en memoria. Solo
 * implementa las consultas que hacen los accesos con código y con Google.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.AUTH_SECRET = randomBytes(32).toString("hex");
process.env.GOOGLE_CLIENT_ID = "cliente-de-prueba";
process.env.GOOGLE_CLIENT_SECRET = "x";
delete process.env.RESEND_API_KEY;

export const ORIGIN = "https://totem.test";
export const state = (globalThis.__auth = { users: [], accounts: [], tokens: [], buckets: new Map(), pushes: [], ip: "203.0.113.1", fail: false });

export function person(id, overrides = {}) {
  return {
    id, email: `${id}@totem.test`, name: id, image: null, password: null, roleCode: "EDITOR", roleLegacy: "EDITOR", specialty: "Editor",
    primaryColor: "#3b82f6", themeId: "default", catppuccinAccent: "mauve", emailVerified: null, ...overrides,
  };
}

export function resetAuth(users) {
  Object.assign(state, { users, accounts: [], tokens: [], pushes: [], ip: "203.0.113.1", fail: false });
  state.buckets.clear();
}

const byKey = ({ provider_providerAccountId: key }) => (row) => row.provider === key.provider && row.providerAccountId === key.providerAccountId;
const tokenMatches = (where) => (row) =>
  row.identifier === where.identifier && (!where.token || row.token === where.token) && (!where.expires || row.expires > where.expires.gt);
const query = (work) => async (args) => {
  if (state.fail) throw new Error("sin base");
  return work(args);
};

state.db = {
  user: {
    findUnique: query(({ where }) => state.users.find((row) => (where.id ? row.id === where.id : row.email === where.email)) ?? null),
    findFirst: query(({ where }) => state.users.find((row) => row.email.toLowerCase() === where.email.equals.toLowerCase()) ?? null),
    update: query(({ where, data }) => Object.assign(state.users.find((row) => row.id === where.id), data)),
    create: query(({ data }) => { state.users.push(data); return data; }),
  },
  account: {
    findUnique: query(({ where }) => {
      const account = state.accounts.find(byKey(where));
      return account ? { ...account, user: state.users.find((row) => row.id === account.userId) } : null;
    }),
    upsert: query(({ where, update, create }) => {
      const account = state.accounts.find(byKey(where));
      if (account) return Object.assign(account, update);
      state.accounts.push(create);
      return create;
    }),
    create: query(({ data }) => { state.accounts.push(data); return data; }),
  },
  verificationToken: {
    create: query(({ data }) => void state.tokens.push(data)),
    findFirst: query(({ where }) => state.tokens.find(tokenMatches(where)) ?? null),
    deleteMany: query(({ where }) => {
      const kept = state.tokens.filter((row) => !tokenMatches(where)(row));
      const count = state.tokens.length - kept.length;
      state.tokens = kept;
      return { count };
    }),
  },
  $transaction: (work) => Promise.all(work),
  // El contador del límite: valores en el orden del INSERT (id, bucket, hash, ventana...).
  $queryRaw: query(({ values }) => {
    const key = values.slice(1, 4).join("|");
    state.buckets.set(key, (state.buckets.get(key) ?? 0) + 1);
    return [{ count: state.buckets.get(key) }];
  }),
  $executeRaw: async () => 0,
};

const fake = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const FAKES = new Map([
  ["@/lib/db", fake("export const db = globalThis.__auth.db;")],
  ["./db.ts", fake("export const db = globalThis.__auth.db;")],
  ["@/lib/system-push", fake("export const sendPushNotification = async (push) => { globalThis.__auth.pushes.push(push); return { success: true }; };")],
  ["next/headers", fake("export const headers = async () => new Headers({ 'x-forwarded-for': globalThis.__auth.ip }); export const cookies = async () => ({});")],
  ["@/lib/after-response", fake("export const runAfterResponse = async (label, work) => { await work(); };")],
]);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (FAKES.has(specifier)) return nextResolve(FAKES.get(specifier), context);
    if (/^next\/(server|navigation|cache)$/.test(specifier)) return nextResolve(`${specifier}.js`, context);
    if (specifier.startsWith("@/") || (specifier.startsWith(".") && context.parentURL?.includes("/src/"))) {
      const base = specifier.startsWith("@/") ? new URL(`../../../src/${specifier.slice(2)}`, import.meta.url) : new URL(specifier, context.parentURL);
      for (const path of [fileURLToPath(base), `${fileURLToPath(base)}.ts`]) {
        if (existsSync(path) && path.endsWith(".ts")) return nextResolve(pathToFileURL(path).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

// NextAuth registra cada acceso rechazado, y en estas pruebas casi todos deben serlo.
const logError = console.error;
console.error = (...args) => (/\[auth\]\[|^\s+at /.test(String(args[0])) ? undefined : logError(...args));

const { NextRequest } = await import("next/server.js");
export const { handlers } = await import("../../../src/auth.ts");

const cookiesOf = (response) => response.headers.getSetCookie().map((item) => item.split(";")[0]);
export const hasSession = (response) => cookiesOf(response).some((item) => /session-token=[^;]{20,}/.test(item));

/** Navegador mínimo: conserva las cookies entre peticiones. */
export function browser() {
  const jar = new Map();
  return async function request(path, form) {
    const response = await handlers[form ? "POST" : "GET"](new NextRequest(new URL(path, ORIGIN), {
      method: form ? "POST" : "GET",
      headers: {
        "x-forwarded-for": state.ip, cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
        ...(form && { "content-type": "application/x-www-form-urlencoded", "x-auth-return-redirect": "1" }),
      },
      ...(form && { body: new URLSearchParams(form) }),
    }));
    for (const cookie of cookiesOf(response)) {
      const at = cookie.indexOf("=");
      jar.set(cookie.slice(0, at), cookie.slice(at + 1));
    }
    return response;
  };
}

export async function csrfToken(request) {
  return (await (await request("/api/auth/csrf")).json()).csrfToken;
}
