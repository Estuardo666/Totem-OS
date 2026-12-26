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

test("date, month and time fields open the app panel on desktop and keep the native one on phones", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "totem-picker-"));
  await build({
    stdin: { resolveDir: root, loader: "tsx", contents: `import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {Input} from './src/components/ui/input';
      import {Label} from './src/components/ui/label';
      import {Button} from './src/components/ui/button';
      import {Dialog,DialogContent,DialogTitle,DialogDescription,DialogTrigger} from './src/components/ui/dialog';
      function Field({id,label,initial,...props}){
        const [value,setValue]=React.useState(initial);
        window.__values={...window.__values,[id]:value};
        return <div className="space-y-2"><Label htmlFor={id}>{label}</Label><Input id={id} value={value} onChange={e=>setValue(e.target.value)} {...props}/></div>;
      }
      createRoot(document.getElementById('root')).render(<main className="p-8">
        <Dialog><DialogTrigger asChild><Button>Abrir</Button></DialogTrigger><DialogContent aria-describedby={undefined}>
          <DialogTitle>Rodaje</DialogTitle>
          <form className="space-y-4" onSubmit={e=>{e.preventDefault();window.__submitted=true;}}>
            <Field id="date" label="Fecha" type="date" initial="2026-12-25" max="2027-01-20"/>
            <Field id="month" label="Mes" type="month" initial="" max="2027-01" />
            <Field id="time" label="Hora" type="time" initial="" clearable={false}/>
            <Field id="off" label="Bloqueada" type="date" initial="2026-12-25" disabled/>
          </form></DialogContent></Dialog></main>);` },
    bundle: true, outfile: path.join(dir, "app.js"), platform: "browser", jsx: "automatic",
    banner: { js: "window.process = window.process || { env: {} };" }, tsconfig: path.join(root, "tsconfig.json"),
  });
  if (shots) execFileSync(process.execPath, [require.resolve("tailwindcss/lib/cli.js"), "-i", "src/app/globals.css", "-o", path.join(dir, "app.css")], { cwd: root, stdio: "ignore" });
  await fs.writeFile(path.join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="app.css"><div id="root"></div><script src="app.js"></script>');
  const url = `file:///${path.join(dir, "index.html").replaceAll("\\", "/")}`;
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "America/Guayaquil", locale: "es-EC" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date("2027-01-01T03:00:00Z")); // 31 de diciembre en Ecuador
    await page.goto(url);
    await page.getByRole("button", { name: "Abrir" }).click();
    const values = () => page.evaluate(() => window.__values);
    const date = page.getByLabel("Fecha", { exact: true });
    const month = page.getByLabel("Mes", { exact: true });
    const time = page.getByLabel("Hora", { exact: true });
    const datePanel = page.getByRole("dialog", { name: "Elegir fecha" });
    const monthPanel = page.getByRole("dialog", { name: "Elegir mes" });
    const timePanel = page.getByRole("dialog", { name: "Elegir hora" });
    const shot = async (name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };

    // Con el ratón: marca el día elegido y hoy, cruza el año y respeta el máximo.
    await date.click();
    await datePanel.waitFor();
    assert.equal(await datePanel.getByRole("button", { pressed: true }).innerText(), "25");
    assert.equal(await datePanel.locator('[aria-current="date"]').innerText(), "31");
    await shot("fecha");
    await datePanel.getByRole("button", { name: "Mes siguiente" }).click();
    await datePanel.getByText("enero de 2027").waitFor();
    assert.equal(await datePanel.getByRole("button", { name: "Mes siguiente" }).isDisabled(), true);
    assert.equal(await datePanel.getByRole("button", { name: "jueves 21 de enero de 2027" }).isDisabled(), true);
    await datePanel.getByRole("button", { name: "lunes 4 de enero de 2027" }).click();
    await datePanel.waitFor({ state: "detached" });
    assert.equal((await values()).date, "2027-01-04");

    // Se puede escribir en el campo con el panel abierto y el calendario acompaña.
    await date.click();
    await date.fill("2026-10-09");
    await datePanel.getByRole("button", { name: "viernes 9 de octubre de 2026", pressed: true }).waitFor();
    // Salto directo a otro mes, y clic en el propio campo sin que se cierre.
    await datePanel.getByRole("button", { name: /octubre de 2026, elegir otro mes/ }).click();
    await datePanel.getByRole("button", { name: "febrero de 2026" }).click();
    await datePanel.getByRole("button", { name: "sábado 28 de febrero de 2026" }).waitFor();
    await date.click();
    assert.equal(await datePanel.isVisible(), true);
    await datePanel.getByRole("button", { name: "Hoy" }).click();
    assert.equal((await values()).date, "2026-12-31");

    // Con el teclado: abre, se mueve, elige y devuelve el foco sin enviar el formulario.
    await date.focus();
    await page.keyboard.press("Alt+ArrowDown");
    await datePanel.locator("[data-cursor]:focus").waitFor();
    for (const key of ["ArrowRight", "ArrowDown", "PageUp", "Home"]) await page.keyboard.press(key);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "lunes 7 de diciembre de 2026");
    await page.keyboard.press("Enter");
    await datePanel.waitFor({ state: "detached" });
    assert.equal((await values()).date, "2026-12-07");
    assert.equal(await page.evaluate(() => document.activeElement.id), "date");

    // Escape cierra el panel, no el diálogo que lo contiene.
    await date.click();
    await page.keyboard.press("Escape");
    await datePanel.waitFor({ state: "detached" });
    assert.equal(await page.getByRole("dialog", { name: "Rodaje" }).isVisible(), true);

    // Mes: vacío propone el actual, respeta el máximo y se puede borrar.
    await month.click();
    await monthPanel.waitFor();
    assert.equal(await monthPanel.getByRole("button", { name: "Borrar" }).count(), 0);
    await monthPanel.getByRole("button", { name: "Año siguiente" }).click();
    assert.equal(await monthPanel.getByRole("button", { name: "febrero de 2027" }).isDisabled(), true);
    await monthPanel.getByRole("button", { name: "enero de 2027" }).click();
    assert.equal((await values()).month, "2027-01");
    await month.click();
    await shot("mes");
    await monthPanel.getByRole("button", { name: "Borrar" }).click();
    assert.equal((await values()).month, "");

    // Hora: primero la hora, luego los minutos.
    await time.click();
    await timePanel.waitFor();
    assert.equal(await timePanel.getByRole("button", { name: "30 minutos" }).isDisabled(), true);
    await timePanel.getByRole("group", { name: /Tarde/ }).getByRole("button").nth(7).click();
    assert.equal((await values()).time, "19:00");
    await shot("hora");
    await timePanel.getByRole("button", { name: "30 minutos" }).click();
    await timePanel.waitFor({ state: "detached" });
    assert.equal((await values()).time, "19:30");

    // Un campo bloqueado no abre nada.
    await page.getByLabel("Bloqueada").click({ force: true });
    assert.equal(await datePanel.count(), 0);
    assert.equal(await page.evaluate(() => window.__submitted), undefined);

    // En el teléfono sigue el selector del sistema.
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const mobile = await phone.newPage();
    await mobile.goto(url);
    await mobile.getByRole("button", { name: "Abrir" }).tap();
    await mobile.getByLabel("Fecha", { exact: true }).tap();
    await mobile.waitForTimeout(300);
    assert.equal(await mobile.getByRole("dialog", { name: "Elegir fecha" }).count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
