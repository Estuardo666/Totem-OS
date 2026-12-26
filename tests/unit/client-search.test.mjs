import assert from "node:assert/strict";
import test from "node:test";
import { matchesSearch, nameInitials, searchClients } from "../../src/lib/client-search.ts";
import { runAfterResponse } from "../../src/lib/after-response.ts";

const clients = ["Zapatería Luna", "Óptica Prisma", "DISEÑO LÁMINAS", "Clínica Óptima", "Prisma Sur"].map((name) => ({ name }));
const found = (query) => searchClients(clients, query).map(({ name }) => name);

test("el buscador ignora tildes, mayúsculas y el orden de las palabras", () => {
  assert.deepEqual(found("optica"), ["Óptica Prisma"]);
  assert.deepEqual(found("  LAMINAS "), ["DISEÑO LÁMINAS"]);
  assert.deepEqual(found("prisma opt"), ["Óptica Prisma"]);
  assert.deepEqual(found("nadie"), []);
});

test("sin texto salen todos por orden alfabético; al buscar, primero los que empiezan así", () => {
  assert.deepEqual(found(""), ["Clínica Óptima", "DISEÑO LÁMINAS", "Óptica Prisma", "Prisma Sur", "Zapatería Luna"]);
  assert.deepEqual(found("prisma"), ["Prisma Sur", "Óptica Prisma"]);
  assert.equal(matchesSearch(null, ""), true);
  assert.equal(matchesSearch(undefined, "a"), false);
});

test("las iniciales nunca quedan vacías", () => {
  assert.equal(nameInitials("andrés  sánchez vélez"), "AS");
  assert.equal(nameInitials("TALLER"), "T");
  assert.equal(nameInitials("(La) Óptica"), "LÓ");
  assert.equal(nameInitials(""), "?");
  assert.equal(nameInitials(null), "?");
});

test("fuera de una petición, los avisos se ejecutan y un fallo no llega a quien guardó", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  let done = false;
  await runAfterResponse("aviso", async () => { done = true; });
  assert.equal(done, true);
  await runAfterResponse("aviso roto", async () => { throw new Error("push caído"); });
  assert.equal(logged.mock.callCount(), 1);
  assert.match(logged.mock.calls[0].arguments[0], /aviso roto/);
});
