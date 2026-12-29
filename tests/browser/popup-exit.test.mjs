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

const mock = `
  const router = { refresh() {}, push() {} };
  const toaster = { toast() {} };
  const session = { data: { user: { id: "u1", role: "ADMIN", name: "Ana" } } };
  const ok = async () => ({ success: true, data: [] });
  module.exports = { useRouter: () => router, useToast: () => toaster, useSession: () => session, getClientOptions: ok };`;

const app = `import React, { StrictMode, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./src/components/ui/select";
  import { AlertDialog, AlertDialogContent, AlertDialogTitle } from "./src/components/ui/alert-dialog";
  import { ClientSelect } from "./src/components/shared/client-select";
  import { TaskSheet } from "./src/components/features/content/task-sheet";
  import { EditTransactionDialog } from "./src/components/features/finance/edit-transaction-dialog";
  import { MonthlyCloseDialog } from "./src/components/features/finance/monthly-close-dialog";
  const client = { id: "c1", name: "Cliente Uno", logo: null, color: "#0055aa" };
  const task = { id: "t1", title: "Pieza uno", type: "FLYER", status: "IDEA", clientId: "c1", client: { ...client, brandAssets: [] }, assignedEditorId: null, assignedCommunityId: null, scheduledAt: null, dueDate: null };
  const transaction = { id: "x1", amount: 50, type: "INCOME", status: "PENDING", description: "Pago", relatedClientId: null };
  const closure = { clientId: "c1", clientName: "Cliente Uno", monthlyRate: 100, monthlyReels: 1, monthlyFlyers: 1, closure: null, recommendation: { status: "FULL", amount: 100 },
    evidence: { publishedReels: 0, approvedReels: 0, publishedFlyers: 0, approvedFlyers: 0, completedShoots: 0 } };
  function App() {
    const [value, setValue] = useState("40");
    const [clientId, setClientId] = useState("");
    // Como en las pantallas reales: al cerrar, el dato pasa a null a la vez.
    const [open, setOpen] = useState(null);
    const change = (isOpen) => { if (!isOpen) setOpen(null); };
    return <div style={{ padding: 40 }}>
      <Select value={value} onValueChange={setValue}>
        <SelectTrigger id="select"><SelectValue /></SelectTrigger>
        <SelectContent>{Array.from({ length: 60 }, (_, i) => <SelectItem key={i} value={String(i)}>Opción {i}</SelectItem>)}</SelectContent>
      </Select>
      <ClientSelect id="client" value={clientId} onValueChange={setClientId} clients={[client]} />
      <AlertDialog open={open === "alert"} onOpenChange={change}><AlertDialogContent><AlertDialogTitle>¿Eliminar?</AlertDialogTitle></AlertDialogContent></AlertDialog>
      {["task", "transaction", "closure", "alert"].map((name) => <button key={name} id={name} onClick={() => setOpen(name)}>{name}</button>)}
      <TaskSheet task={open === "task" ? task : null} open={open === "task"} onOpenChange={change} users={[]} clients={[client]} />
      <EditTransactionDialog transaction={open === "transaction" ? transaction : null} open={open === "transaction"} onOpenChange={change} />
      <MonthlyCloseDialog item={open === "closure" ? closure : null} open={open === "closure"} onOpenChange={change} year={2026} month={12} />
    </div>;
  }
  createRoot(document.getElementById("root")).render(<StrictMode><App /></StrictMode>);`;

async function withPage(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "totem-popup-exit-"));
  const [css] = await Promise.all([
    fs.readFile(path.join(root, "src/app/globals.css"), "utf8").then((source) =>
      postcss([tailwind(path.join(root, "tailwind.config.ts"))]).process(source, { from: path.join(root, "src/app/globals.css") })),
    build({
      stdin: { resolveDir: root, loader: "tsx", contents: app },
      bundle: true, outfile: path.join(dir, "app.js"), platform: "browser", jsx: "automatic",
      // En desarrollo, para que StrictMode monte dos veces como en local.
      define: { "process.env.NODE_ENV": '"development"' }, logLevel: "error",
      banner: { js: "window.process = window.process || { env: {} };" },
      tsconfig: path.join(root, "tsconfig.json"),
      plugins: [{ name: "mock-server-boundaries", setup(bundler) {
        bundler.onResolve({ filter: /^(next\/navigation|next-auth\/react|@\/actions\/|@\/components\/ui\/use-toast)/ }, () => ({ path: "boundaries", namespace: "mock" }));
        bundler.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: mock, loader: "js" }));
      } }],
    }),
  ]);
  await fs.writeFile(path.join(dir, "style.css"), css.css);
  await fs.writeFile(path.join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><div id="root" class="totem-app-root"></div><script src="app.js"></script>');
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`file:///${path.join(dir, "index.html").replaceAll("\\", "/")}`);
    await page.locator("#select").waitFor();
    // Anota cada animación de salida que empieza, con lo que se veía en ese momento.
    await page.evaluate(() => {
      window.__exits = [];
      document.addEventListener("animationstart", (event) => {
        if (!/Hide$|Out$/.test(event.animationName)) return;
        const box = event.target.getBoundingClientRect();
        const list = [...event.target.querySelectorAll("*")].find((node) => node.scrollTop > 0);
        window.__exits.push({ name: event.animationName, text: event.target.textContent, x: Math.round(box.x + box.width / 2), scroll: list?.scrollTop ?? 0 });
      }, true);
    });
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const exitsOf = async (page, name) => {
  await page.waitForFunction((name) => window.__exits.some((exit) => exit.name === name), name, { timeout: 3000 });
  const exits = await page.evaluate(() => window.__exits.splice(0));
  return exits.find((exit) => exit.name === name);
};

test("los selectores se desvanecen al cerrar, en su sitio y sin estorbar", async () => {
  await withPage(async (page) => {
    await page.locator("#select").click();
    await page.locator('[role="option"]').first().waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.locator("[data-exit-ghost]").count(), 0, "no debe haber copia mientras está abierto");
    const before = await page.evaluate(() => ({
      x: (({ x, width }) => Math.round(x + width / 2))(document.querySelector('[role="listbox"]').getBoundingClientRect()),
      scroll: [...document.querySelectorAll('[role="listbox"] *')].find((node) => node.scrollTop > 0)?.scrollTop ?? 0,
    }));
    assert.ok(before.scroll > 0, "la opción elegida obliga a desplazar la lista");
    await page.keyboard.press("Escape");
    const exit = await exitsOf(page, "scaleOut");
    assert.match(exit.text, /Opción 40/);
    assert.ok(Math.abs(exit.x - before.x) <= 1);
    assert.equal(exit.scroll, before.scroll);

    await page.locator("[data-exit-ghost]").waitFor({ state: "detached" });
    await page.locator("#client").click();
    await page.locator('[role="option"]').first().click();
    assert.match((await exitsOf(page, "scaleOut")).text, /Cliente Uno/);
    await page.waitForTimeout(200);
    assert.equal(await page.locator("[data-exit-ghost]").count(), 0);
    assert.match(await page.locator("#client").innerText(), /Cliente Uno/);
  });
});

test("los diálogos conservan su contenido durante el cierre y se reabren limpios", async () => {
  await withPage(async (page) => {
    for (const [name, field, text] of [["task", 'input[name="title"]', /Editar Tarea/], ["transaction", 'input[type="number"]', /Editar Transacción/], ["closure", "textarea", /Cliente Uno/]]) {
      await page.locator(`#${name}`).click();
      const input = page.locator(`[role="dialog"] ${field}`).first();
      await input.waitFor();
      const original = await input.inputValue();
      await input.fill("77");
      await page.waitForTimeout(300);
      await page.keyboard.press("Escape");
      assert.match((await exitsOf(page, "dialogHide")).text, text, name);
      await page.locator('[role="dialog"]').waitFor({ state: "detached" });

      await page.locator(`#${name}`).click();
      await input.waitFor();
      await page.waitForTimeout(100);
      assert.equal(await input.inputValue(), original, `${name}: lo descartado no debe volver`);
      await page.keyboard.press("Escape");
      await page.locator('[role="dialog"]').waitFor({ state: "detached" });
      await page.evaluate(() => { window.__exits = []; });
    }
    await page.locator("#alert").click();
    await page.locator('[role="alertdialog"]').waitFor();
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    assert.match((await exitsOf(page, "dialogHide")).text, /Eliminar/);
    await page.locator('[role="alertdialog"]').waitFor({ state: "detached" });
  });
});
