# Reversión del cambio de año 2027

Estos cambios son solo de código: no hay migraciones ni cambios de configuración. Revertir significa volver a la versión anterior y **conservar la base**. No restaures un respaldo sobre producción: borraría lo registrado después.

## Cuándo revertir

- Una pantalla financiera falla de forma repetida.
- Una cifra no se explica con [las diferencias esperadas](year-rollover-2027-audit.md#cifras-que-cambiarán-al-publicar).
- Aparecen cobros o pagos duplicados.

## Pasos

1. En Vercel, usa *Instant Rollback* al despliegue `dpl_ANytgn2dUfyCLPKzsaMa2Dqvst97` (commit `feab60c`). Es la vía más rápida.
2. En GitHub, revierte el merge con un PR nuevo desde `main`. Sin este paso, el siguiente despliegue volvería a publicar los cambios.
3. Confirma que `totem-os.vercel.app` sirve el commit esperado.
4. Si se redesplegó el worker SRI, vuelve también a su paquete anterior.

No uses `vercel --prod` desde una copia local ni `git push --force`.

## Qué pasa con los datos creados mientras tanto

| Dato | Con el código anterior |
|---|---|
| Fechas de cobro nuevas | Válidas: la columna ya existía |
| Tarifas congeladas (`ClientBillingException`) | Válidas: usan un tipo que ya existía |
| Gastos y cobros nuevos | Válidos. Los gastos del día 1 volverían a mostrarse en el mes anterior |
| Facturas SRI | Sin cambios. **No reinicies ni edites los secuenciales** |

Al revertir reaparecen los errores descritos en la auditoría, incluidos los cobros dobles por clics simultáneos.

## Si hay datos dañados

1. No borres ni edites registros.
2. Haz un respaldo nuevo con `scripts/backup-postgres-encrypted.mjs`.
3. Ejecuta `scripts/diagnose-year-rollover.mjs` (solo lectura) y guarda el resultado.
4. Compara con el respaldo restaurado en un contenedor local: `scripts/restore-postgres-backup-local.mjs`.
5. Corrige caso por caso, con autorización y comprobante.
