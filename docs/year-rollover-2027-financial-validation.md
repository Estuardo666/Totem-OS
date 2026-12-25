# Validación financiera del cambio de año 2027

Todo se ejecutó contra PostgreSQL local y desechable, con la fecha simulada. Nada tocó producción, el SRI, Meta ni WhatsApp.

## Qué fecha usa cada cifra

| Vista | Pregunta que responde | Fecha |
|---|---|---|
| Caja, Tesorería, Utilidades, Asistente | ¿Cuándo se movió el dinero? | `paidAt`; si falta, la de registro |
| Resultado del mes, Reportes históricos, Liquidación, Dashboard | ¿A qué mes corresponde? | Devengo |
| Cobranza | ¿Qué se debe todavía? | Todas las mensualidades sin saldar, de cualquier año |
| Reembolsos | ¿Qué se debe hoy? | Sin límite de fecha |

Reglas que ya existían y se mantienen:

- Un ingreso registrado como transacción se reconoce al cobrarse, en su mes de devengo.
- Un registro histórico pagado sin `paidAt` cuenta en su mes de registro. No se inventa una fecha.

## Simulación integral

Escenario: A paga $500 en diciembre; B debe $600 de diciembre y paga el 5 de enero; C debe $400; D paga $700 en enero. Hay gastos de $100 el 31 de diciembre y $150 el 1 de enero, un honorario de diciembre de $300 pagado en enero, un reembolso pendiente de $80 y un fondo de $3.000.

| # | Vista | Diciembre 2026 | Enero 2027 | Resultado |
|---|---|---|---|---|
| 1 | Dashboard | — | Ingresos $700; reembolsos $80 | Correcto |
| 2 | Resumen mensual: cobrado | $500 | $1.300, de los cuales $600 son de diciembre | Correcto |
| 2 | Resumen mensual: ingreso reconocido | $1.100 | $700 | Correcto |
| 3 | Cobranza | — | $400, solo el cliente C | Correcto |
| 4 | Reporte de gastos | $180 | $150 | Correcto |
| 5 | Tesorería: salidas pagadas | $100 | $450 | Correcto |
| 6 | Utilidades: cobrado − gastos − honorarios | 500 − 180 − 0 = $320 | 1.300 − 150 − 300 = $850 | Correcto |
| 7 | Reportes históricos: gastos con honorarios | $480 | $150 | Correcto |
| 8 | Exportación CSV: cobrado por cliente | A $500 | B $600 y D $700 | Correcto |
| 9 | Asistente: cobrado | $500 | $1.300; por cobrar $400 | Correcto |
| — | Fondo de emergencia | $3.000 | $3.000 | Correcto |

Resultado idéntico en las cuatro zonas horarias. No se crearon registros de más: 5 transacciones y 3 gastos.

### Diferencias legítimas

- **$1.100 reconocidos y $500 cobrados en diciembre.** Los $600 de B corresponden a diciembre, pero entraron en enero.
- **$180 en gastos y $100 en salidas de diciembre.** Los $80 los adelantó una persona del equipo y la empresa aún no los devuelve.
- **$480 en el histórico y $180 en gastos de diciembre.** El histórico suma los $300 del honorario devengado en diciembre.
- **$320 de utilidad en diciembre.** Utilidades descuenta el gasto adelantado desde que ocurre, aunque el reembolso siga pendiente.

### Antes de la corrección

| Servidor | Cifra | Obtenido | Correcto |
|---|---|---|---|
| Ecuador (producción) | Gastos de diciembre | $330 | $180 |
| UTC | Cobrado en caja de diciembre | $1.100 | $500 |
| UTC | Honorarios en caja de diciembre | $300 | $0 |

En producción, los $150 del 1 de enero se sumaban a diciembre.

## Casos solicitados

| Caso | Prueba | Resultado |
|---|---|---|
| Gasto del 1 de enero | Todos los reportes, un solo mes | Pasa |
| Gasto del 31 de diciembre, 23:59 | Instantes críticos | Pasa |
| Factura de diciembre cobrada en enero | Cobranza, caja y asistente | Pasa |
| Pago parcial entre años | Conserva el saldo en su mes | Pasa |
| Deuda de diciembre pendiente | Sigue en cobranza | Pasa |
| Honorario de diciembre pendiente | Salda diciembre, sale de la caja de enero | Pasa |
| Honorario pagado el 31 de diciembre y registrado en enero | Sale de la caja de diciembre | Pasa |
| Reembolso pendiente | Se conserva | Pasa |
| Fondo de emergencia | Mantiene saldo; aportes simultáneos no se pierden | Pasa |
| Distribución aprobada | Conserva importes y estado | Pasa |
| Pago el día 31 en febrero | Vence el 28 o 29 | Pasa |
| Tarifa nueva | No cambia meses anteriores ni cierres | Pasa |
| Transacción editada tras el pago | Conserva la fecha | Pasa |
| Doble solicitud de pago | Un solo efecto | Pasa |
| Enero 2027 contra diciembre 2026 | Compara con el mes anterior | Pasa |
| Eneros de años distintos | No se mezclan | Pasa |
| Histórico sin `paidAt` | Cuenta en su mes de registro y sigue sin fecha | Pasa |
| Mes sin actividad | Ceros, sin errores | Pasa |
| Año bisiesto 2028 | 29 de febrero | Pasa |
| Publicación de enero | Conserva su programación | Pasa |
| Secuencial SRI | 1236 → 1237 | Pasa |

Los 17 instantes críticos se comprueban con el proceso en UTC, America/Guayaquil, America/New_York y Europe/Madrid. El filtro de fechas se comprueba para cada día entre el 1 de diciembre de 2026 y el 2 de marzo de 2028.

## Ejecuciones

| Validación | Antes | Después |
|---|---|---|
| `npm run typecheck` | 0 errores | 0 errores |
| `npm run lint` | 0 errores, 15 avisos | 0 errores, los mismos 15 avisos |
| `npm run test:unit` | 322 de 322 | 355 de 355 |
| Integración existente | 45 de 45 (CI de `main`) | 45 de 45 |
| Cambio de año, finanzas | 12 de 64 | 68 de 68, con un caso añadido después |
| Cambio de año, resto | 18 de 40 | 40 de 40 |
| Modal de transacciones en Chrome | No se midió | 1 de 1 |
| `npx prisma validate` | Válido | Válido |
| `next build` | No se midió | Correcto, 72 páginas |
| Typecheck de los workers SRI y WhatsApp | No se midió | 0 errores |
| Contrato de API | No se midió | Sin cambios |

Notas de entorno:

- La integración necesita PostgreSQL en UTC, como en CI. Con la zona de Windows, una prueba de límite de solicitudes falla también en el código original.
- Una prueba de WhatsApp exige que el nombre de la base contenga `test` o `staging`.
- El build necesita variables de Pusher; se usaron valores ficticios.

## Cómo repetirlo

```powershell
# Base local vacía. Las pruebas se niegan a correr contra un servidor remoto.
$env:DATABASE_URL = "postgresql://totem_test:totem_test@localhost:5432/totem_test?schema=public"
$env:DATABASE_URL_UNPOOLED = $env:DATABASE_URL
$env:TOTEM_TEST_DATABASE = "1"
npx prisma migrate deploy
npm run test:unit
npm run test:integration
```
