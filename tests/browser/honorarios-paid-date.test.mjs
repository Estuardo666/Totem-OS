import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "@playwright/test";
const require = createRequire(import.meta.url);
const { build } = require("../../worker/node_modules/esbuild");
const root = path.resolve(import.meta.dirname, "../..");

test("a fee for a past month asks for its payment date and sends it, online and offline", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "totem-honorarios-date-"));
  const mock = `export const useRouter=()=>({refresh(){}});
    export const useSession=()=>({data:{user:{id:'cuser00001',role:'ADMIN'}}});
    export const useToast=()=>({toast(){}});
    export const getClientOptions=async()=>({success:true,data:[]});
    export const getUsers=async()=>({success:true,data:[{id:'cuser00001',name:'Ana Rojas',image:null},{id:'cuser00002',name:'Luis Mora',image:null}]});
    export const createExpense=async()=>({success:true});
    export const createTransaction=async(input)=>{ (window.__created??=[]).push(input); return {success:true}; };`;
  await build({
    stdin: { resolveDir: root, loader: "tsx", contents: `import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {TransactionDialog} from './src/components/features/finance/transaction-dialog';
      createRoot(document.getElementById('root')).render(<TransactionDialog defaultTab="honorarios"><button>Abrir</button></TransactionDialog>);` },
    bundle: true, outfile: path.join(dir, "app.js"), platform: "browser", jsx: "automatic",
    banner: { js: "window.process = window.process || { env: {} };" },
    tsconfig: path.join(root, "tsconfig.json"),
    plugins: [{ name: "mock-server-boundaries", setup(bundler) {
      bundler.onResolve({ filter: /^(next\/navigation|next-auth\/react|@\/actions\/|@\/components\/ui\/use-toast)/ }, () => ({ path: "boundaries", namespace: "mock" }));
      bundler.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: mock, loader: "js" }));
    } }],
  });
  await fs.writeFile(path.join(dir, "index.html"), '<div id="root"></div><script src="app.js"></script>');
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "America/Guayaquil" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date("2027-01-08T15:00:00Z"));
    await page.goto(`file:///${path.join(dir, "index.html").replaceAll("\\", "/")}`);

    const paidDate = page.getByLabel("Fecha de pago");
    const fill = async (...users) => {
      await page.getByRole("button", { name: "Abrir" }).click();
      for (const user of users) await page.getByRole("checkbox", { name: user }).click();
      await page.getByLabel("Monto ($)").fill("250");
    };
    const submit = async () => {
      await page.getByRole("button", { name: "Registrar Honorarios" }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
    };
    const summary = (inputs) => inputs.map(({ type, amount, userId, periodMonth, paidAt }) => [type, amount, userId, periodMonth, paidAt]);

    // Mes en curso: no se pregunta y el servidor usa el momento del registro.
    await fill("Ana");
    assert.equal(await paidDate.count(), 0);
    await submit();
    assert.deepEqual(summary(await page.evaluate(() => window.__created)), [["HONORARIOS", 250, "cuser00001", "2027-01", undefined]]);

    // Mes anterior: propone hoy, no admite futuro y manda la fecha elegida para cada persona.
    await fill("Ana", "Luis");
    await page.getByLabel("Mes correspondiente").fill("2026-12");
    assert.equal(await paidDate.inputValue(), "2027-01-08");
    assert.equal(await paidDate.getAttribute("max"), "2027-01-08");
    await paidDate.fill("2026-12-31");
    await page.getByText("Sale de la caja el 31 de diciembre de 2026.").waitFor();
    if (process.env.MODAL_SCREENSHOT) await page.screenshot({ path: process.env.MODAL_SCREENSHOT });
    await submit();
    assert.deepEqual(summary((await page.evaluate(() => window.__created)).slice(1)), [
      ["HONORARIOS", 250, "cuser00001", "2026-12", "2026-12-31"],
      ["HONORARIOS", 250, "cuser00002", "2026-12", "2026-12-31"],
    ]);

    // Sin conexión: la fecha queda en la cola, y al reabrir no se arrastra la anterior.
    await page.getByRole("button", { name: "Abrir" }).waitFor();
    await context.setOffline(true);
    await fill("Luis");
    await page.getByLabel("Mes correspondiente").fill("2026-12");
    assert.equal(await paidDate.inputValue(), "2027-01-08");
    await paidDate.fill("2026-12-30");
    await submit();
    const queue = await page.evaluate(() => JSON.parse(localStorage.getItem("totem_finance_offline_queue")));
    assert.deepEqual(summary(queue.map((item) => item.payload)), [["HONORARIOS", 250, "cuser00002", "2026-12", "2026-12-30"]]);
    assert.equal((await page.evaluate(() => window.__created)).length, 3);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
