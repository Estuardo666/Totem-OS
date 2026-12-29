import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "@playwright/test";
import postcss from "postcss";
import tailwind from "tailwindcss";
const require = createRequire(import.meta.url);
const { build } = require("../../worker/node_modules/esbuild");
const root = path.resolve(import.meta.dirname, "../..");

// El servidor tarda a propósito: nada de lo que se ve al hacer clic debe esperarlo.
const SERVER_DELAY = 1500;

const mock = `
  const session = { data: { user: { id: "cuser00000", role: "ADMIN", name: "Ana Rojas" } } };
  const router = { refresh() { window.__refreshed = (window.__refreshed ?? 0) + 1; } };
  const params = new URLSearchParams();
  const toast = (message) => { (window.__toasts ??= []).push(message.title); (window.__descriptions ??= []).push(message.description); };
  const toaster = { toast };
  const api = {
    useSession: () => session,
    useRouter: () => router,
    usePathname: () => "/content",
    useSearchParams: () => params,
    useToast: () => toaster,
    getTaskDetail: () => new Promise((resolve) => setTimeout(() => resolve(window.__detailFails
      ? { success: false, error: "Tarea no disponible" } : { success: true, data: window.__detail }), ${SERVER_DELAY})),
    getUsers: async () => ({ success: true, data: window.__users }),
    updateTaskCover: (id, change) => {
      if (window.__coverStale) return Promise.reject(new Error('Server Action "60250dc8" was not found on the server.'));
      (window.__covers ??= []).push(change);
      return new Promise((resolve) => setTimeout(() => resolve(window.__coverFails
        ? { success: false, error: "Sin conexión" }
        : { success: true, data: { coverImageUrl: null, coverReadyAt: change.ready ? new Date() : null } }), ${SERVER_DELAY}));
    },
  };
  module.exports = api;`;

const app = `import React, { Profiler } from "react";
  import { createRoot } from "react-dom/client";
  import { FactoryDashboard } from "./src/components/features/content/factory-dashboard";
  import { ContentFactoryWrapper } from "./src/components/features/content/content-factory-wrapper";
  const pad = (n) => String(n).padStart(5, "0");
  const clients = Array.from({ length: 80 }, (_, i) => ({ id: "cclient" + pad(i), name: "Cliente " + pad(i), logo: null, color: "#0055aa", status: "ACTIVE" }));
  const users = Array.from({ length: 12 }, (_, i) => ({ id: "cuser" + pad(i), name: "Persona " + i, image: null, role: "USER" }));
  const statuses = ["IDEA", "SCRIPT", "RECORDED", "EDITING", "REVIEW_CLIENT", "CLIENT_APPROVED", "PUBLISHED"];
  const now = new Date();
  const tasks = Array.from({ length: 240 }, (_, i) => ({
    id: "ctask" + pad(i), title: "Pieza " + pad(i), type: "REEL", status: statuses[i % 7], clientId: clients[i % 80].id, client: { ...clients[i % 80], brandAssets: [] },
    assignedEditorId: users[i % 12].id, assignedEditor: users[i % 12], assignedCommunityId: users[(i + 1) % 12].id, assignedCommunity: users[(i + 1) % 12],
    scheduledAt: now, dueDate: now, publishedAt: now, coverImageUrl: null, coverReadyAt: null, postCopy: null, scriptUrl: null, audioBriefUrl: null, clientFeedback: null,
  }));
  window.__work = 0;
  window.__detail = tasks[2];
  window.__users = users;
  const dashboard = { view: "general", availableViews: ["general"], now, clientPace: [], nextShoots: [], calendar: { period: { year: now.getFullYear(), month: now.getMonth() + 1 }, shoots: [], tasks: [] },
    tasks: tasks.slice(0, 14).map((task) => ({ ...task, priority: "MEDIUM", updatedAt: now, pendingChanges: 0, latestChange: null, needsMetrics: false })) };
  if (location.hash === "#dashboard") createRoot(document.getElementById("root")).render(
    <FactoryDashboard data={dashboard} actor={{ userId: "cuser00000", role: "ADMIN" }} clients={clients} monthSummary={null} />);
  else createRoot(document.getElementById("root")).render(
    <Profiler id="app" onRender={(_id, _phase, actual) => { window.__work += actual; }}>
      <ContentFactoryWrapper tasks={tasks} clients={clients} users={users} shootings={[]} strategies={[]} />
    </Profiler>);`;

async function openBoard(run, hash = "") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "totem-content-speed-"));
  const [css] = await Promise.all([
    fs.readFile(path.join(root, "src/app/globals.css"), "utf8").then((source) =>
      postcss([tailwind(path.join(root, "tailwind.config.ts"))]).process(source, { from: path.join(root, "src/app/globals.css") })),
    build({
      stdin: { resolveDir: root, loader: "tsx", contents: app },
      bundle: true, outfile: path.join(dir, "app.js"), platform: "browser", jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' }, logLevel: "error",
      alias: { "react-dom/client": "react-dom/profiling" },
      banner: { js: "window.process = window.process || { env: {} };" },
      tsconfig: path.join(root, "tsconfig.json"),
      plugins: [{ name: "mock-server-boundaries", setup(bundler) {
        bundler.onResolve({ filter: /^(next\/navigation|next-auth\/react|@\/actions\/|@\/components\/ui\/use-toast)/ }, () => ({ path: "boundaries", namespace: "mock" }));
        // Cuenta cuántas veces se dibuja una tarjeta.
        bundler.onLoad({ filter: /TaskCard\.tsx$/ }, async (file) => ({ loader: "tsx", contents: (await fs.readFile(file.path, "utf8"))
          .replace("  const assignees = ", "  (window as any).__cards = ((window as any).__cards ?? 0) + 1;\n  const assignees = ") }));
        bundler.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: mock, loader: "js" }));
      } }],
    }),
  ]);
  await fs.writeFile(path.join(dir, "style.css"), css.css);
  await fs.writeFile(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><div id="root" class="totem-app-root"></div><script src="app.js"></script>');
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`file:///${path.join(dir, "index.html").replaceAll("\\", "/")}${hash}`);
    await page.locator(hash ? "section" : "[data-task-id]").first().waitFor();
    await page.waitForTimeout(700);
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Pulsa como un ratón real y mide hasta el fotograma que ya muestra `shown`. */
const press = (page, target, shown) => page.evaluate(async ([target, shown]) => {
  const element = document.querySelector(target);
  window.__work = 0;
  const start = performance.now();
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    const Kind = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    element.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", view: window }));
  }
  while (!document.querySelector(shown)) await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  await new Promise((resolve) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = resolve; port2.postMessage(0); });
  return { ms: Math.round(performance.now() - start), work: Math.round(window.__work) };
}, [target, shown]);

const closeAll = async (page, role) => {
  await page.keyboard.press("Escape");
  await page.locator(role).waitFor({ state: "detached" });
  await page.waitForTimeout(300);
};

if (process.env.MEASURE) test("medición", async () => {
  await openBoard(async (page) => {
    const median = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
    const report = async (name, target, shown, role) => {
      const samples = [];
      for (let i = 0; i < 3; i++) { samples.push(await press(page, target, shown)); await closeAll(page, role); }
      console.log(name, "ms", median(samples.map((s) => s.ms)), "react", median(samples.map((s) => s.work)), "primera", samples.length && JSON.stringify(samples[0]));
    };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await report("tarea", '[data-task-id="ctask00005"] h4', '[role="dialog"]', '[role="dialog"]');
    await page.evaluate(() => [...document.querySelectorAll('button[role="combobox"]')].filter((b) => b.offsetParent).forEach((b, i) => b.setAttribute("data-t", i)));
    await report("clientes", '[data-t="0"]', '[role="option"]', '[role="listbox"]');
    await report("mes", '[data-t="1"]', '[role="option"]', '[role="listbox"]');
    await report("usuarios", '[data-t="2"]', '[role="option"]', '[role="listbox"]');
  });
});

test("abrir una tarea no vuelve a dibujar el tablero y la portada se marca sin esperar al servidor", async () => {
  await openBoard(async (page) => {
    const card = page.locator('[data-task-id="ctask00005"]');
    const checkbox = page.getByRole("checkbox", { name: "Ya está hecha" });

    assert.equal(await card.getByText("Falta portada").count(), 1);

    await page.evaluate(() => { window.__cards = 0; });
    await card.locator("h4").click();
    await checkbox.waitFor();
    assert.equal(await page.evaluate(() => window.__cards), 0, "abrir la ficha no redibuja tarjetas");

    // Marcada al momento, con el servidor aún sin responder, y la tarjeta de detrás también.
    const state = await checkbox.evaluate(async (node) => {
      node.click();
      await new Promise(requestAnimationFrame);
      return { checked: node.getAttribute("aria-checked"), disabled: node.disabled };
    });
    assert.deepEqual(state, { checked: "true", disabled: false });
    assert.equal(await card.getByText("Falta portada").count(), 0);

    // Dos cambios seguidos: gana el último, aunque el primero responda después.
    await checkbox.click();
    assert.equal(await checkbox.getAttribute("aria-checked"), "false");
    await page.waitForTimeout(SERVER_DELAY + 300);
    assert.equal(await checkbox.getAttribute("aria-checked"), "false");
    assert.deepEqual(await page.evaluate(() => window.__covers), [{ ready: true }, { ready: false }]);

    // Si el servidor falla, vuelve a lo guardado y lo dice.
    await page.evaluate(() => { window.__coverFails = true; });
    await checkbox.click();
    assert.equal(await checkbox.getAttribute("aria-checked"), "true");
    await page.waitForFunction(() => window.__toasts?.includes("No se guardó la portada"));
    assert.equal(await checkbox.getAttribute("aria-checked"), "false");
    assert.equal(await card.getByText("Falta portada").count(), 1);
    assert.equal(await page.evaluate(() => window.__refreshed), undefined);

    // Pestaña de antes de un despliegue: la acción ya no existe. Lo explica y la ficha sigue ahí.
    await page.evaluate(() => { window.__coverStale = true; });
    await checkbox.click();
    await page.waitForFunction(() => window.__descriptions?.at(-1)?.includes("versión nueva"));
    assert.equal(await checkbox.getAttribute("aria-checked"), "false");
    await closeAll(page, '[role="dialog"]');

    // Con un menú abierto, el clic fuera solo lo cierra: no abre la tarjeta de debajo.
    for (const name of ["Filtrar por cliente", null]) {
      const filter = name ? page.getByRole("combobox", { name }) : page.getByRole("combobox").filter({ hasText: "Todos los tipos" });
      await filter.first().click();
      await page.getByRole("listbox").waitFor();
      const box = await page.locator('[data-task-id="ctask00000"]').boundingBox();
      await page.mouse.click(box.x + 20, box.y + 20);
      await page.getByRole("listbox").waitFor({ state: "detached" });
      assert.equal(await page.getByRole("dialog").count(), 0);
    }

    // Abrir un menú no toca la página: el body cambia, pero nada de eso se hereda.
    const inherited = () => card.locator("h4").evaluate((node) => {
      const style = getComputedStyle(node);
      return [style.pointerEvents, style.getPropertyValue("--removed-body-scroll-bar-size")];
    });
    const before = await inherited();
    await page.getByRole("combobox").filter({ hasText: "Todos los tipos" }).first().click();
    await page.getByRole("listbox").waitFor();
    assert.equal(await page.evaluate(() => document.body.style.pointerEvents), "none");
    assert.deepEqual(await inherited(), before);
  });
});

test("desde el dashboard la ficha se abre al hacer clic y sus datos llegan después", async () => {
  await openBoard(async (page) => {
    const dialog = page.getByRole("dialog", { name: "Editar Tarea" });
    const task = page.getByRole("button", { name: /Pieza 00002/ }).first();
    await page.waitForTimeout(600);
    await task.click();
    await dialog.getByText("Cargando la tarea").waitFor({ timeout: SERVER_DELAY / 2 });
    assert.equal(await dialog.getByRole("button", { name: "Guardar Cambios" }).count(), 0);
    await dialog.getByRole("button", { name: "Guardar Cambios" }).waitFor();
    assert.equal(await dialog.getByPlaceholder("Título de la tarea").inputValue(), "Pieza 00002");
    assert.equal(await dialog.getByText("Persona 2", { exact: true }).count(), 1);
    await closeAll(page, '[role="dialog"]');

    // Cerrada antes de que lleguen los datos, no vuelve a aparecer sola.
    await task.click();
    await dialog.waitFor();
    await closeAll(page, '[role="dialog"]');
    await page.waitForTimeout(SERVER_DELAY + 200);
    assert.equal(await dialog.count(), 0);

    await page.evaluate(() => { window.__detailFails = true; });
    await task.click();
    await page.waitForFunction(() => window.__toasts?.includes("No se pudo abrir la tarea"));
    await dialog.waitFor({ state: "detached" });
  }, "#dashboard");
});

test("la ficha del tablero muestra a los responsables", async () => {
  await openBoard(async (page) => {
    for (const [id, editor, community] of [["ctask00005", "Persona 5", "Persona 6"], ["ctask00009", "Persona 9", "Persona 10"]]) {
      await page.locator(`[data-task-id="${id}"] h4`).click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await page.waitForTimeout(300);
      const shown = await dialog.getByRole("combobox").filter({ visible: true }).allInnerTexts();
      assert.ok(shown.some((text) => text.endsWith(editor)) && shown.some((text) => text.endsWith(community)), JSON.stringify(shown));
      await closeAll(page, '[role="dialog"]');
    }
  });
});
