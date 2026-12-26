import assert from "node:assert/strict";
import test from "node:test";
import { buildCoverReminder, canEditCover, coverDueDate, isCoverPending } from "../../src/lib/content-cover.ts";
import { bucketByDate, buildQueue, coverDateLabel, publishLabel, summarizeQueue } from "../../src/lib/content-factory.ts";

// Miércoles 16 de diciembre de 2026, 08:00 en Ecuador.
const now = new Date("2026-12-16T13:00:00Z");
const day = (value) => new Date(`2026-12-${String(value).padStart(2, "0")}T17:00:00Z`);

let sequence = 0;
const reel = (overrides) => ({
  id: `r${sequence += 1}`, title: `Reel ${sequence}`, type: "REEL", status: "EDITING", priority: "MEDIUM", dueDate: null, scheduledAt: null,
  updatedAt: now, postCopy: null, scriptUrl: null, coverImageUrl: null, coverReadyAt: null, pendingChanges: 0, latestChange: null,
  needsMetrics: false, assignedEditorId: "ana", assignedCommunityId: "luz", client: { id: "c", name: "Café", logo: null, color: null },
  assignedEditor: null, assignedCommunity: null, clientName: "Café", ...overrides,
});

test("la portada se pide desde Grabado hasta subirla, marcarla o publicar", () => {
  assert.equal(isCoverPending(reel({ status: "IDEA" })), false);
  assert.equal(isCoverPending(reel({ status: "SCRIPT" })), false);
  for (const status of ["RECORDED", "EDITING", "REVIEW_CLIENT", "CLIENT_APPROVED"]) {
    assert.equal(isCoverPending(reel({ status })), true, status);
  }
  assert.equal(isCoverPending(reel({ coverImageUrl: "https://utfs.io/f/x" })), false);
  assert.equal(isCoverPending(reel({ coverReadyAt: now })), false);
  assert.equal(isCoverPending(reel({ status: "PUBLISHED" })), false);
  assert.equal(isCoverPending(reel({ status: "CANCELLED" })), false);
  assert.equal(isCoverPending(reel({ type: "FLYER" })), false);
});

test("se entrega dos días antes de publicar y se mueve con la fecha", () => {
  assert.equal(coverDueDate({ scheduledAt: day(18) }).toISOString(), day(16).toISOString());
  assert.equal(coverDueDate({ scheduledAt: null }), null);
  // Una fecha guardada a medianoche UTC sigue siendo ese día, también al cambiar de año.
  assert.equal(coverDateLabel(reel({ scheduledAt: new Date("2027-01-01T00:00:00Z") }), now), "30 dic");
});

test("la portada se puede subir aunque el reel ya esté aprobado", () => {
  const approved = { assignedEditorId: "ana", assignedCommunityId: "luz" };
  assert.equal(canEditCover({ userId: "luz", role: "EDITOR" }, approved), true);
  assert.equal(canEditCover({ userId: "jefa", role: "ADMIN" }, approved), true);
  assert.equal(canEditCover({ userId: "otra", role: "EDITOR" }, approved), false);
  assert.equal(canEditCover({ userId: "ana", role: "USER" }, approved), false);
});

test("la cola Portadas junta todas las pendientes por fecha de publicación", () => {
  const undated = reel({ status: "RECORDED" });
  const later = reel({ scheduledAt: day(28) });
  const today = reel({ status: "CLIENT_APPROVED", scheduledAt: day(18) });
  const late = reel({ scheduledAt: day(17) });
  const tasks = [undated, later, today, late, reel({ coverReadyAt: now, scheduledAt: day(17) }), reel({ type: "STORY", scheduledAt: day(17) }), reel({ status: "IDEA", scheduledAt: day(17) })];
  for (const view of ["general", "community", "editor"]) {
    const covers = buildQueue(view, tasks, now).find((group) => group.id === "covers");
    assert.deepEqual(covers.tasks.map((task) => task.id), [late.id, today.id, later.id, undated.id]);
    assert.deepEqual(bucketByDate(covers.tasks, now, coverDueDate).map((bucket) => bucket.id), ["late", "today", "later", "undated"]);
  }
  assert.equal(coverDateLabel(late, now), "1 día tarde");
  assert.equal(coverDateLabel(today, now), "Hoy");
  assert.equal(publishLabel(late, now), "Se publica mañana");
  assert.equal(publishLabel(today, now), "Se publica el viernes");
  assert.equal(publishLabel(later, now), "Se publica el 28 dic");
  assert.match(summarizeQueue("community", buildQueue("community", tasks, now), now), /2 portadas por entregar$/);
});

test("el aviso dice cuántos reels salen mañana y qué portadas faltan", () => {
  const ready = () => reel({ scheduledAt: day(17), coverReadyAt: now });
  const missing = reel({ title: "Promo", scheduledAt: day(17) });
  assert.deepEqual(buildCoverReminder([ready(), missing, ready()], now), {
    title: "Mañana salen 3 reels, falta 1 portada", message: "Promo (Café)",
  });
  // Una idea con fecha para mañana no va a salir: ni se cuenta ni se reclama.
  assert.equal(buildCoverReminder([missing, reel({ status: "IDEA", scheduledAt: day(17) })], now).title, "Mañana sale 1 reel, falta 1 portada");
  const dueToday = reel({ title: "Testimonio", scheduledAt: day(18) });
  assert.deepEqual(buildCoverReminder([dueToday], now), { title: "Hoy toca 1 portada", message: "Testimonio (Café)" });
  const many = [17, 17, 18, 18, 18].map((value, index) => reel({ title: `T${index}`, scheduledAt: day(value) }));
  assert.deepEqual(buildCoverReminder(many, now), {
    title: "Mañana salen 2 reels, faltan 2 portadas", message: "T0 (Café), T1 (Café), T2 (Café) y 2 más",
  });
});

test("sin portadas pendientes no se envía ningún aviso", () => {
  assert.equal(buildCoverReminder([], now), null);
  assert.equal(buildCoverReminder([reel({ scheduledAt: day(17), coverReadyAt: now })], now), null);
  assert.equal(buildCoverReminder([reel({ scheduledAt: day(19) }), reel({})], now), null);
});
