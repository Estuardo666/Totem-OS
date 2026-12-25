# Lista de control del cambio de año

Sirve también para 2028 y años posteriores: las reglas no dependen de un año concreto.

## Antes de publicar

- [ ] Respaldar la base principal con `scripts/backup-postgres-encrypted.mjs` y comprobar la restauración local.
- [ ] Respaldar la base del SRI.
- [ ] Confirmar en Neon la retención y la recuperación a un punto en el tiempo.
- [ ] Revisar las [cifras que cambiarán](year-rollover-2027-audit.md#cifras-que-cambiarán-al-publicar).
- [ ] Comprobar que `origin/main` y producción siguen en el mismo commit.
- [ ] Aprobar y fusionar el PR.

## Después de publicar

- [ ] El commit desplegado en Vercel es el del merge.
- [ ] Abren Finanzas, Por Cobrar, Resumen mensual, Utilidades y Contenido.
- [ ] El total por cobrar coincide con el anterior, salvo diferencias explicadas.
- [ ] Redesplegar el worker SRI para corregir la fecha en los correos.
- [ ] Autorizar y ejecutar `scripts/diagnose-year-rollover.mjs`, que es de solo lectura.

## 31 de diciembre

- [ ] Hacer un respaldo final de ambas bases.
- [ ] Anotar el total por cobrar, el saldo del fondo, los reembolsos pendientes y el último secuencial SRI.
- [ ] No reiniciar, cerrar ni borrar nada: el cambio es automático a medianoche de Ecuador.

## 1 de enero

- [ ] Finanzas abre en enero y permite ver diciembre.
- [ ] Las deudas de diciembre siguen en Por Cobrar, además de las de enero.
- [ ] El saldo del fondo y los reembolsos coinciden con lo anotado.
- [ ] Un gasto con fecha 1 de enero aparece solo en enero.
- [ ] Las tareas sin terminar y las publicaciones de enero siguen visibles.
- [ ] La primera factura SRI continúa la numeración.
- [ ] Hay un solo cobro programado por cliente.

## Primera semana

- [ ] Un pago atrasado suma a la caja de enero y salda diciembre.
- [ ] La distribución de utilidades de diciembre no cambió de importe.
- [ ] Confirmar con el contador la tarifa de IVA vigente.

## Criterios de aceptación

| Criterio | Estado | Evidencia |
|---|---|---|
| El cambio ocurre a medianoche de Ecuador | Cumplido | 17 instantes × 4 zonas |
| Sin dependencia funcional del año 2026 | Cumplido | Búsqueda en el código y pruebas hasta 2028 |
| No se pierde información histórica | Cumplido | Sin migraciones ni borrados |
| Sin movimientos duplicados | Parcial | Clics simultáneos cubiertos. Falta el reintento sin conexión al crear |
| No se reinician saldos | Cumplido | Simulación |
| Las deudas anteriores siguen vigentes | Cumplido | Simulación |
| Los pagos atrasados se contabilizan bien | Cumplido | Integración |
| Los gastos del primer día están en su mes | Cumplido | Integración |
| Los honorarios mantienen su período | Cumplido | Integración |
| Las utilidades usan los movimientos correctos | Cumplido | Simulación |
| Los reembolsos pendientes se conservan | Cumplido | Simulación |
| El fondo mantiene su saldo | Cumplido | Integración |
| Los secuenciales continúan | Cumplido | Integración sin envío al SRI |
| Las tareas pendientes siguen disponibles | Cumplido | Integración |
| Las publicaciones futuras conservan su fecha | Cumplido | Integración |
| La comparación diciembre-enero funciona | Cumplido | Simulación |
| Los permisos siguen funcionando | Cumplido | Suite de permisos existente |
| Las bases continúan aisladas | Cumplido en código | Configuración de producción sin verificar |
| Las pruebas nuevas demuestran las correcciones | Cumplido | Fallan en el código anterior |
| Sin regresiones en las pruebas existentes | Cumplido | 322 unitarias y 45 de integración |
| Funciona para 2028 y posteriores | Cumplido | Bisiesto y enero de 2028 |
| El trabajo previo está preservado | Cumplido | Rama aislada desde `origin/main` |
| Hay un procedimiento de reversión | Cumplido | [Reversión](year-rollover-2027-rollback.md) |
