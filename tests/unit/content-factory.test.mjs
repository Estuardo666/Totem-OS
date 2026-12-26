import assert from "node:assert/strict";
import test from "node:test";
import {
  availableFactoryViews, bucketByDate, buildClientPace, buildQueue, buildWeek, dateLabel, idleLabel,
  initialGroup, monthGrid, nextStep, pickFactoryView, pickFocus, shootDayKey, summarizeQueue, teamViewFor,
} from "../../src/lib/content-factory.ts";

// Miércoles 16 de diciembre de 2026, 10:00 en Ecuador.
const now = new Date("2026-12-16T15:00:00Z");
const day = (value) => new Date(`2026-12-${String(value).padStart(2, "0")}T17:00:00Z`);
const EDITOR = { userId: "ana", role: "EDITOR" };
const ADMIN = { userId: "jefa", role: "ADMIN" };

let sequence = 0;
const task = (overrides) => ({
  id: `t${sequence += 1}`, title: "Pieza", type: "REEL", status: "EDITING", priority: "MEDIUM", dueDate: null, scheduledAt: null,
  updatedAt: now, postCopy: null, scriptUrl: null, pendingChanges: 0, latestChange: null, needsMetrics: false, coverImageUrl: null, coverReadyAt: now,
  assignedEditorId: "ana", assignedCommunityId: "luz", client: { id: "c", name: "Café", logo: null, color: null },
  assignedEditor: null, assignedCommunity: null, ...overrides,
});
const ids = (groups, id) => groups.find((group) => group.id === id).tasks.map((item) => item.id);

test("cada persona ve su vista y administración las tres", () => {
  assert.equal(teamViewFor("Community Manager"), "community");
  assert.equal(teamViewFor("Editor de video"), "editor");
  assert.equal(teamViewFor(null), "editor");
  assert.deepEqual(availableFactoryViews({ role: "ADMIN", specialty: null, hasOtherWork: false }), ["general", "community", "editor"]);
  assert.deepEqual(availableFactoryViews({ role: "EDITOR", specialty: "community", hasOtherWork: false }), ["community"]);
  assert.deepEqual(availableFactoryViews({ role: "EDITOR", specialty: "Editor", hasOtherWork: true }), ["editor", "community"]);
});

test("la URL no puede abrir una vista que no corresponde", () => {
  assert.equal(pickFactoryView(["editor"], "general"), "editor");
  assert.equal(pickFactoryView(["editor"], undefined), "editor");
  assert.equal(pickFactoryView(["general", "community", "editor"], "community"), "community");
});

test("la cola de edición separa correcciones, en curso, por empezar y en espera", () => {
  const fix = task({ pendingChanges: 2, dueDate: day(20) });
  const returned = task({ status: "REVIEW_CLIENT", pendingChanges: 1, dueDate: day(18) });
  const editing = task({ dueDate: day(17) });
  const ready = task({ status: "RECORDED" });
  const waiting = task({ status: "REVIEW_INTERNAL" });
  const groups = buildQueue("editor", [fix, returned, editing, ready, waiting, task({ status: "PUBLISHED" }), task({ status: "IDEA" })], now);
  assert.deepEqual(ids(groups, "fix"), [returned.id, fix.id]);
  assert.deepEqual(ids(groups, "editing"), [editing.id]);
  assert.deepEqual(ids(groups, "ready"), [ready.id]);
  assert.deepEqual(ids(groups, "waiting"), [waiting.id]);
  assert.equal(initialGroup(groups), "fix");
  assert.equal(pickFocus(groups, now), returned);
  assert.equal(pickFocus(buildQueue("editor", [waiting], now), now), null);
  // Una entrega vencida va antes que una corrección con margen, y la cola se abre ahí.
  const late = task({ dueDate: day(14) });
  const withLate = buildQueue("editor", [fix, editing, late], now);
  assert.equal(pickFocus(withLate, now), late);
  assert.equal(initialGroup(withLate, late), "editing");
});

test("la cola de community junta lo aprobado y avisa de lo que está en riesgo", () => {
  const approved = task({ status: "CLIENT_APPROVED", scheduledAt: day(15) });
  const legacy = task({ status: "APPROVED", scheduledAt: day(16) });
  const risky = task({ status: "REVIEW_CLIENT", scheduledAt: day(19) });
  const far = task({ status: "EDITING", scheduledAt: day(20) });
  const groups = buildQueue("community", [legacy, approved, risky, far, task({ status: "SCRIPT" })], now);
  assert.deepEqual(ids(groups, "publish"), [approved.id, legacy.id]);
  assert.deepEqual(ids(groups, "risk"), [risky.id]);
  assert.equal(ids(groups, "plan").length, 1);
  assert.equal(summarizeQueue("community", groups, now), "1 publicación atrasada, 1 para publicar hoy, 1 en riesgo");
});

test("lo que espera al cliente no cuenta como atraso del equipo", () => {
  const review = task({ status: "REVIEW_CLIENT", dueDate: day(1) });
  const late = task({ dueDate: day(14) });
  const groups = buildQueue("general", [review, late], now);
  assert.deepEqual(ids(groups, "late"), [late.id]);
  assert.equal(dateLabel(late, now), "2 días tarde");
  assert.equal(dateLabel(review, now), "1 dic");
  assert.equal(summarizeQueue("general", buildQueue("general", [], now), now), "Todo al día");
});

test("las publicadas sin métricas solo aparecen en su grupo", () => {
  const published = task({ status: "PUBLISHED", needsMetrics: true, scheduledAt: day(2) });
  const groups = buildQueue("general", [published], now);
  assert.deepEqual(groups.filter((group) => group.tasks.length > 0).map((group) => group.id), ["metrics"]);
});

test("las fechas se leen en palabras y se agrupan por cercanía", () => {
  const dates = [15, 16, 17, 21, 23, 24].map((value) => task({ dueDate: day(value) }));
  assert.deepEqual(dates.map((item) => dateLabel(item, now)), ["1 día tarde", "Hoy", "Mañana", "Lunes", "23 dic", "24 dic"]);
  assert.equal(dateLabel(task({ dueDate: new Date("2027-01-01T00:00:00Z") }), now), "1 ene 2027");
  assert.deepEqual(
    bucketByDate([...dates, task({})], now).map((bucket) => [bucket.id, bucket.tasks.length]),
    [["late", 1], ["today", 1], ["week", 3], ["later", 1], ["undated", 1]],
  );
  assert.equal(idleLabel({ updatedAt: day(12) }, now), "4 días sin cambios");
});

test("solo se ofrece el siguiente paso que la persona puede dar", () => {
  assert.equal(nextStep(task({ status: "RECORDED" }), EDITOR)?.status, "EDITING");
  assert.equal(nextStep(task({}), EDITOR)?.status, "REVIEW_CLIENT");
  assert.equal(nextStep(task({ assignedEditorId: "otra" }), EDITOR), null);
  assert.equal(nextStep(task({ status: "REVIEW_CLIENT" }), EDITOR), null);
  assert.equal(nextStep(task({ status: "REVIEW_CLIENT", pendingChanges: 1 }), EDITOR)?.status, "EDITING");
  // Publicar es de administración: a community no se le ofrece un botón que fallaría.
  assert.equal(nextStep(task({ status: "CLIENT_APPROVED" }), { userId: "luz", role: "EDITOR" }), null);
  assert.equal(nextStep(task({ status: "CLIENT_APPROVED" }), ADMIN)?.status, "PUBLISHED");
});

test("la semana empieza hoy en Ecuador aunque en UTC ya sea mañana", () => {
  const night = new Date("2026-12-31T23:30:00-05:00");
  const party = task({ dueDate: new Date("2026-12-31T17:00:00Z") });
  const week = buildWeek([party], night, (item) => item.dueDate);
  assert.deepEqual([week[0].key, week[6].key], ["2026-12-31", "2027-01-06"]);
  assert.deepEqual(week.map((item) => item.tasks.length), [1, 0, 0, 0, 0, 0, 0]);
  // 19:00 en Ecuador es medianoche UTC: el rodaje sigue siendo de ese día.
  assert.equal(shootDayKey(new Date("2026-12-17T00:00:00Z")), "2026-12-16");
});

test("el mes se muestra en semanas completas de lunes a domingo", () => {
  const grid = monthGrid({ year: 2027, month: 2 });
  assert.equal(grid.length, 28);
  assert.equal(monthGrid({ year: 2026, month: 12 })[0].key, "2026-11-30");
  assert.equal(monthGrid({ year: 2026, month: 12 }).filter((cell) => cell.inMonth).length, 31);
});

test("el ritmo compara con el día del mes y no con el total", () => {
  const row = (name, published, planned = { reels: 0, flyers: 0 }) => ({
    client: { id: name, name, logo: null, color: null }, plan: { reels: 8, flyers: 4 }, published, planned,
  });
  const none = { reels: 0, flyers: 0 };
  // El día 2 nadie está atrasado por no haber publicado.
  assert.equal(buildClientPace([row("A", none)], day(2))[0].state, "onTrack");
  const rows = buildClientPace([
    row("Al día", { reels: 4, flyers: 2 }, { reels: 4, flyers: 0 }),
    row("Atrás", { reels: 1, flyers: 0 }),
    row("Lista", { reels: 9, flyers: 4 }),
    { ...row("Sin plan", none), plan: none },
  ], now);
  assert.deepEqual(rows.map((item) => [item.client.name, item.state, item.done, item.expected, item.unplanned]), [
    ["Atrás", "behind", 1, 6, 11], ["Al día", "onTrack", 6, 6, 2], ["Lista", "complete", 12, 6, 0],
  ]);
  // Un reel de más no cubre un flyer que falta.
  assert.equal(buildClientPace([row("Desigual", { reels: 12, flyers: 0 })], now)[0].done, 8);
});
