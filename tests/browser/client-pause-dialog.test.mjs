import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { chromium } from "@playwright/test";
const require = createRequire(import.meta.url);
const { build } = require("../../worker/node_modules/esbuild");
const root = path.resolve(import.meta.dirname, "../..");
const shots = process.env.PICKER_SCREENSHOTS;

test("changing a client status asks about its unpaid months, from the card menu and the edit form", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "totem-pause-"));
  const mock = `export const useRouter=()=>({refresh(){},push(){}});
    export const useToast=()=>({toast(t){(window.__toasts??=[]).push(t.title);},dismiss(){}});
    export const useRedirectOnAuthError=()=>()=>false;
    export const deleteClient=async()=>({success:true});
    export const generateShareToken=async()=>({success:true});
    export const UploadButton=()=>null;
    export const getClientPauseBillingPlan=async(id,status)=>({success:true,data:window.__plan(status)});
    export const updateClient=async(id,input)=>{(window.__saved??=[]).push([input.status,input.waivedPeriods]);return window.__fail?{success:false,error:'cambió'}:{success:true};};`;
  await build({
    stdin: { resolveDir: root, loader: "tsx", contents: `import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ClientCardContextMenu} from './src/components/features/clients/client-card-context-menu';
      import {EditClientDialog} from './src/components/features/clients/edit-client-dialog';
      const client={id:'ccliente00000000000000001',name:'Cliente Demo',status:'ACTIVE',color:'#2563eb',monthlyReels:3,monthlyFlyers:1,monthlyRate:140,paymentDay:15,shareToken:null};
      function App(){const [edit,setEdit]=React.useState(false);const [status,setStatus]=React.useState('ACTIVE');window.__status=setStatus;
        const c={...client,status};
        return <main className="p-8"><ClientCardContextMenu client={c} onEdit={()=>setEdit(true)} canEdit isAdmin><div>Tarjeta</div></ClientCardContextMenu>
          <button onClick={()=>setEdit(true)}>Editar</button><EditClientDialog client={c} open={edit} onOpenChange={setEdit} users={[]}/></main>;}
      createRoot(document.getElementById('root')).render(<App/>);` },
    bundle: true, outfile: path.join(dir, "app.js"), platform: "browser", jsx: "automatic",
    banner: { js: "window.process = window.process || { env: {} };" }, tsconfig: path.join(root, "tsconfig.json"),
    plugins: [{ name: "mock-server-boundaries", setup(bundler) {
      bundler.onResolve({ filter: /^(next\/navigation|@\/actions\/|@\/hooks$|@\/utils\/uploadthing|@\/components\/ui\/use-toast)/ }, () => ({ path: "boundaries", namespace: "mock" }));
      bundler.onResolve({ filter: /share-report-button$/ }, () => ({ path: "share", namespace: "mock" }));
      bundler.onLoad({ filter: /^share$/, namespace: "mock" }, () => ({ contents: "export const ShareReportButton=()=>null;", loader: "js" }));
      bundler.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents: mock, loader: "js" }));
    } }],
  });
  if (shots) execFileSync(process.execPath, [require.resolve("tailwindcss/lib/cli.js"), "-i", "src/app/globals.css", "-o", path.join(dir, "app.css")], { cwd: root, stdio: "ignore" });
  await fs.writeFile(path.join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="app.css"><div id="root"></div><script src="app.js"></script>');
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.__plan = (status) => status === "ACTIVE"
        ? { action: "RESUME", months: [
            { period: "2026-11", label: "noviembre de 2026", amount: 140, waive: false },
            { period: "2027-01", label: "enero de 2027", amount: 140, waive: true },
            { period: "2027-02", label: "febrero de 2027", amount: 140, waive: true },
            { period: "2027-03", label: "marzo de 2027", amount: 140, waive: false } ] }
        : status === "DEBT" ? { action: "NONE", months: [] }
        : { action: "PAUSE", months: [
            { period: "2026-11", label: "noviembre de 2026", amount: 140, waive: false },
            { period: "2026-12", label: "diciembre de 2026", amount: 140, waive: true } ] };
    });
    await page.goto(`file:///${path.join(dir, "index.html").replaceAll("\\", "/")}`);
    const saved = () => page.evaluate(() => window.__saved ?? []);
    const change = async (label) => {
      await page.getByText("Tarjeta").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Cambiar estado" }).click();
      await page.getByRole("menuitem", { name: label, exact: true }).click();
    };
    const pick = (month, option) => page.getByRole("radiogroup", { name: month }).getByRole("radio", { name: option, exact: true });
    const shot = async (name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };

    // Pausar: propone no cobrar el mes en curso, conserva la deuda anterior y cancelar no guarda nada.
    const pause = page.getByRole("alertdialog", { name: "Pausar a Cliente Demo" });
    await change("Pausado");
    await pause.waitFor();
    assert.equal(await pick("diciembre de 2026", "No cobrar").getAttribute("aria-checked"), "true");
    assert.equal(await pick("noviembre de 2026", "Cobrar").getAttribute("aria-checked"), "true");
    assert.match(await pause.innerText(), /Quedará debiendo \$?\s?140/);
    await shot("pausar");
    await pause.getByRole("button", { name: "Cancelar" }).click();
    await pause.waitFor({ state: "detached" });
    assert.deepEqual(await saved(), []);
    await change("Pausado");
    await pick("noviembre de 2026", "No cobrar").click();
    await pause.getByText("No quedará debiendo nada de estos meses.").waitFor();
    await pause.getByRole("button", { name: "Pausar" }).click();
    await pause.waitFor({ state: "detached" });
    assert.deepEqual(await saved(), [["PAUSED", ["2026-11", "2026-12"]]]);

    // Sin meses que decidir, el estado cambia directamente.
    await change("En deuda");
    await page.waitForFunction(() => window.__saved.length === 2);
    assert.equal((await saved())[1][0], "DEBT");

    // Reactivar desde el formulario: el diálogo se abre encima y conserva el resto de cambios.
    await page.evaluate(() => window.__status("PAUSED"));
    await page.getByRole("button", { name: "Editar" }).click();
    const form = page.getByRole("dialog", { name: /Editar/ });
    await form.getByRole("combobox").first().click();
    await page.getByRole("option", { name: "Activo", exact: true }).click();
    await form.getByRole("button", { name: "Guardar Cambios" }).click();
    const resume = page.getByRole("alertdialog", { name: "Reactivar a Cliente Demo" });
    await resume.waitFor();
    assert.match(await resume.innerText(), /Quedará debiendo \$?\s?280/);
    await shot("reactivar");
    await resume.getByRole("button", { name: "Reactivar" }).click();
    await resume.waitFor({ state: "detached" });
    await form.waitFor({ state: "detached" });
    assert.deepEqual((await saved())[2], ["ACTIVE", ["2027-01", "2027-02"]]);

    // Si los meses cambiaron mientras tanto, avisa y vuelve a preguntar.
    await page.evaluate(() => { window.__status("ACTIVE"); window.__fail = true; });
    await change("Inactivo");
    const inactive = page.getByRole("alertdialog", { name: "Marcar a Cliente Demo como inactivo" });
    await inactive.getByRole("button", { name: "Marcar inactivo" }).click();
    await inactive.waitFor({ state: "detached" });
    assert.equal((await page.evaluate(() => window.__toasts)).at(-1), "Error");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
