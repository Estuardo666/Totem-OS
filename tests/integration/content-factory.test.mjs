/**
 * Content Factory por rol y portadas de reels, con las acciones reales sobre
 * PostgreSQL efímero. Pusher y push están sustituidos: nada sale de la prueba.
 */
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { ec, prisma, restoreClock, setNow } from "./finance-harness.mjs";
import { prisma as resetClient, resetDatabase } from "./prisma-test-db.mjs";
import { signInAs } from "./fakes/auth-session.mjs";

const { duplicateTask, getTaskDetail, updateTaskCover } = await import("../../src/actions/content-actions.ts");
const { getContentDashboardData } = await import("../../src/actions/dashboard-actions.ts");
const { sendCoverReminders } = await import("../../src/lib/cover-reminders.ts");

const cuid = (name) => `c${name}`.padEnd(25, "0");
const ADMIN = cuid("admin");
const EDITOR = cuid("editor");
const COMMUNITY = cuid("community");
const CLIENT = cuid("client");
const IMAGE = "https://utfs.io/f/portada.png";

const ok = (result) => {
  assert.equal(result.success, true, result.error);
  return result.data;
};
const signIn = (id, role) => signInAs({ id, role, roleLegacy: role, roleCode: role, name: id, email: `${id}@totem.test` });
const reel = (name, data = {}) => prisma.contentTask.create({
  data: {
    id: cuid(name), title: name, type: "REEL", status: "EDITING", clientId: CLIENT,
    assignedEditorId: EDITOR, assignedCommunityId: COMMUNITY, scheduledAt: ec("2026-12-17 12:00:00"), dueDate: ec("2026-12-16 12:00:00"), ...data,
  },
});

beforeEach(async () => {
  restoreClock();
  await resetDatabase();
  setNow(ec("2026-12-16 08:00:00"));
  for (const [id, role, specialty] of [[ADMIN, "ADMIN", null], [EDITOR, "EDITOR", "Editor"], [COMMUNITY, "EDITOR", "Community Manager"]]) {
    await prisma.user.create({ data: { id, name: id, email: `${id}@totem.test`, roleLegacy: role, roleCode: role, specialty } });
  }
  await prisma.client.create({ data: { id: CLIENT, name: "Café", status: "ACTIVE", color: "#2563eb", monthlyRate: 0, monthlyReels: 8, monthlyFlyers: 4 } });
});
afterEach(() => restoreClock());
after(async () => {
  await Promise.all([prisma.$disconnect(), resetClient.$disconnect()]);
});

test("cada persona recibe su vista y solo sus piezas", async () => {
  await reel("mine");
  await reel("other", { assignedEditorId: null, assignedCommunityId: null });

  signIn(COMMUNITY, "EDITOR");
  const community = ok(await getContentDashboardData({ view: "general" }));
  assert.equal(community.view, "community");
  assert.deepEqual(community.availableViews, ["community"]);
  assert.deepEqual(community.tasks.map((task) => task.title), ["mine"]);
  assert.equal(community.clientPace[0].total, 12);

  signIn(EDITOR, "EDITOR");
  const editor = ok(await getContentDashboardData());
  assert.equal(editor.view, "editor");
  assert.deepEqual(editor.clientPace, []);

  signIn(ADMIN, "ADMIN");
  const admin = ok(await getContentDashboardData());
  assert.deepEqual(admin.availableViews, ["general", "community", "editor"]);
  assert.equal(admin.tasks.length, 2);
});

test("el calendario trae los datos del mes pedido", async () => {
  await reel("enero", { scheduledAt: ec("2027-01-05 12:00:00") });
  signIn(ADMIN, "ADMIN");
  assert.deepEqual(ok(await getContentDashboardData()).calendar.tasks, []);
  const january = ok(await getContentDashboardData({ month: "2027-01" })).calendar;
  assert.deepEqual([january.period, january.tasks.map((task) => task.title)], [{ year: 2027, month: 1 }, ["enero"]]);
});

test("la portada se sube, se marca y se quita aunque el reel esté aprobado", async () => {
  const task = await reel("aprobado", { status: "CLIENT_APPROVED" });
  signIn(COMMUNITY, "EDITOR");
  assert.equal(ok(await updateTaskCover(task.id, { image: IMAGE })).coverImageUrl, IMAGE);
  assert.deepEqual(ok(await updateTaskCover(task.id, { image: null })), { coverImageUrl: null, coverReadyAt: null });
  assert.ok(ok(await updateTaskCover(task.id, { ready: true })).coverReadyAt);
  assert.equal(ok(await updateTaskCover(task.id, { ready: false })).coverReadyAt, null);
  assert.equal(ok(await getTaskDetail(task.id)).title, "aprobado");
  assert.equal((await prisma.contentTask.findUnique({ where: { id: task.id } })).status, "CLIENT_APPROVED");

  assert.equal((await updateTaskCover(task.id, { image: "javascript:alert(1)" })).success, false);
  assert.equal((await updateTaskCover(task.id, { status: "PUBLISHED" })).success, false);
});

test("nadie cambia ni abre un reel que no tiene asignado", async () => {
  const task = await reel("ajeno", { assignedCommunityId: null });
  signIn(COMMUNITY, "EDITOR");
  assert.equal((await updateTaskCover(task.id, { image: IMAGE })).success, false);
  assert.equal((await getTaskDetail(task.id)).success, false);
  assert.equal((await prisma.contentTask.findUnique({ where: { id: task.id } })).coverImageUrl, null);
});

test("un reel duplicado no hereda la portada", async () => {
  const task = await reel("original", { coverImageUrl: IMAGE });
  signIn(ADMIN, "ADMIN");
  const copy = ok(await duplicateTask(task.id));
  assert.deepEqual([copy.coverImageUrl, copy.coverReadyAt], [null, null]);
});

test("el aviso diario llega una vez a cada responsable y a administración", async () => {
  await reel("falta");
  await reel("lista", { coverImageUrl: IMAGE });
  await reel("idea", { status: "IDEA" });
  await reel("lejana", { scheduledAt: ec("2026-12-28 12:00:00") });
  const now = ec("2026-12-16 08:00:00");
  assert.equal((await sendCoverReminders(now)).notified, 3);
  const sent = await prisma.notification.findMany({ where: { type: "COVER_REMINDER" } });
  assert.deepEqual(sent.map((item) => item.userId).toSorted(), [ADMIN, EDITOR, COMMUNITY].toSorted());
  assert.ok(sent.every((item) => item.message === "Mañana salen 2 reels, falta 1 portada: falta (Café)"));
  // Vercel puede repetir la ejecución.
  assert.equal((await sendCoverReminders(now)).notified, 0);
  assert.equal(await prisma.whatsAppMessage.count(), 0);
});
