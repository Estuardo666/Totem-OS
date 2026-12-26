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

test("a new transaction offers only active clients, with search and never an empty photo", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "totem-client-select-"));
  const mock = `export const useRouter=()=>({refresh(){ window.__refreshed=(window.__refreshed??0)+1; }});
    export const useSession=()=>({data:{user:{id:'cuser00001',role:'ADMIN'}}});
    export const useToast=()=>({toast(){}});
    const client=(id,name,status,logo=null)=>({id,name,status,logo,color:'#000000',monthlyRate:100});
    export const getClientOptions=async()=>({success:true,data:[
      client('cclient0001','Óptica Prisma','ACTIVE','/no-existe/logo.png'),
      client('cclient0002','Taller Andino','ACTIVE'),
      client('cclient0003','Café Pausado','PAUSED'),
      client('cclient0004','Moda Deuda','DEBT'),
      client('cclient0005','Bazar Archivado','ARCHIVED')]});
    export const getUsers=async()=>({success:true,data:[{id:'cuser00001',name:'Ana Rojas',image:null}]});
    export const createExpense=async(input)=>{ window.__expense=input; return {success:true}; };
    export const createTransaction=async(input)=>{ window.__income=input; return {success:true}; };`;
  await build({
    stdin: { resolveDir: root, loader: "tsx", contents: `import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {TransactionDialog} from './src/components/features/finance/transaction-dialog';
      createRoot(document.getElementById('root')).render(<TransactionDialog defaultTab="income"><button>Abrir</button></TransactionDialog>);` },
    bundle: true, outfile: path.join(dir, "app.js"), platform: "browser", jsx: "automatic",
    banner: { js: "window.process = window.process || { env: {} };" },
    tsconfig: path.join(root, "tsconfig.json"),
    plugins: [{ name: "mock-server-boundaries", setup(bundler) {
      bundler.onResolve({ filter: /^(next\/navigation|next-auth\/react|@\/actions\/|@\/components\/ui\/use-toast)/ }, () => ({ path: "boundaries", namespace: "mock" }));
      bundler.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: mock, loader: "js" }));
    } }],
  });
  await fs.writeFile(path.join(dir, "index.html"), '<meta charset="utf-8"><div id="root"></div><script src="app.js"></script>');
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`file:///${path.join(dir, "index.html").replaceAll("\\", "/")}`);
    await page.getByRole("button", { name: "Abrir" }).click();

    const options = () => page.getByRole("option").allTextContents();
    const search = page.getByRole("textbox", { name: "Buscar cliente" });

    // Ingreso: solo activos, con sus iniciales delante si no hay foto o si la foto falla.
    const income = page.getByRole("dialog").getByRole("combobox").first();
    await income.click();
    await search.waitFor();
    await page.getByRole("option", { name: "Taller Andino" }).waitFor();
    await page.waitForFunction(() => !document.querySelector('[role="option"] img'));
    assert.deepEqual(await options(), ["ÓPÓptica Prisma", "TATaller Andino", "Otros"]);

    await search.fill("OPTICA");
    assert.deepEqual(await options(), ["ÓPÓptica Prisma", "Otros"]);
    await search.fill("deuda");
    assert.deepEqual(await options(), ["Otros"]);
    await page.getByText("Sin resultados").waitFor();
    await search.fill("taller");
    await search.press("Enter");
    await search.waitFor({ state: "detached" });
    assert.match(await income.textContent(), /Taller Andino/);
    // Elegir con Enter no envía el formulario.
    assert.equal(await page.evaluate(() => window.__income), undefined);

    // Gasto: el mismo buscador y los mismos clientes.
    await page.getByRole("tab", { name: "Gasto", exact: true }).click();
    await page.getByRole("combobox").filter({ hasText: "Sin cliente" }).click();
    await page.getByRole("option", { name: "Taller Andino" }).waitFor();
    assert.deepEqual((await options()).map((text) => text.replace(/^(ÓP|TA)/, "")), ["Sin cliente", "Óptica Prisma", "Taller Andino"]);
    await page.getByRole("option", { name: "Óptica Prisma" }).click();
    await page.getByLabel("Descripción").fill("Lentes de muestra");
    await page.getByLabel("Monto").fill("20");
    await page.getByRole("button", { name: "Guardar Gasto" }).click();
    await page.waitForFunction(() => window.__expense);
    assert.equal(await page.evaluate(() => window.__expense.clientId), "cclient0001");
    // La acción ya devuelve la página al día: no se pide otra vez.
    assert.equal(await page.evaluate(() => window.__refreshed), undefined);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
