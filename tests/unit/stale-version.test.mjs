import assert from "node:assert/strict";
import test from "node:test";
import { claimStaleReload, isStaleVersionError } from "../../src/lib/stale-version.ts";

test("reconoce los fallos de una pestaña de antes del despliegue, y solo esos", () => {
  const chunk = new Error("Loading chunk 4821 failed.");
  chunk.name = "ChunkLoadError";
  assert.equal(isStaleVersionError(chunk), true);
  assert.equal(isStaleVersionError(new Error('Server Action "60250dc8" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action')), true);
  assert.equal(isStaleVersionError(new Error("Failed to fetch")), false);
  assert.equal(isStaleVersionError(new Error("No autorizado")), false);
  assert.equal(isStaleVersionError(null), false);
});

test("recarga una vez y no entra en bucle", () => {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  const now = Date.UTC(2026, 11, 29);
  assert.equal(claimStaleReload(storage, now), true);
  assert.equal(claimStaleReload(storage, now + 5_000), false);
  assert.equal(claimStaleReload(storage, now + 61_000), true);
  assert.equal(claimStaleReload({ getItem() { throw new Error("bloqueado"); }, setItem() {} }, now), false);
});
