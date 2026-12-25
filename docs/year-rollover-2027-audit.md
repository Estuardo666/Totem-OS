# Auditoría del cambio de año 2026 → 2027

| | |
|---|---|
| Versión auditada | `feab60c7e9ed1dfbabc58f36f57a5bbd0b0b8099` (`origin/main`, #42) |
| Versión en producción | La misma. `totem-os.vercel.app` apunta a `dpl_ANytgn2dUfyCLPKzsaMa2Dqvst97`, commit `feab60c`. Comprobado el 25 de diciembre de 2026. No hay correcciones que existan solo en producción |
| Rama | `codex/year-rollover-2027-financial-integrity` |
| Migraciones | Ninguna. El esquema no cambia |
| Datos de producción | No se leyeron ni se modificaron |

Los números de línea del apartado "Origen" son del commit auditado. Documentos relacionados: [validación financiera](year-rollover-2027-financial-validation.md), [lista de control](year-rollover-2027-checklist.md) y [reversión](year-rollover-2027-rollback.md).

## Resultado

Sin estas correcciones, el 1 de enero habría producido cifras equivocadas en gastos, utilidades y cobranza. No habría borrado datos ni reiniciado saldos. Las nuevas pruebas fallan sobre el código auditado y pasan sobre esta rama.

| Suite nueva | Código auditado | Esta rama |
|---|---|---|
| Finanzas: 17 casos × 4 zonas horarias (el último, añadido después) | 52 de 64 fallan | 68 de 68 pasan |
| Tarifas, asistente, horas, contenido y SRI: 10 casos × 4 zonas | 22 de 40 fallan | 40 de 40 pasan |

La simulación de finanzas se amplió después de esa medición con el histórico, la exportación y el asistente. El caso ya fallaba antes de ampliarlo.

## Causa raíz

Una fecha guardada como `2027-01-01T00:00:00Z` puede significar dos cosas:

- **Un día de calendario** elegido en un formulario: el 1 de enero.
- **Un momento real**: las 19:00 del 31 de diciembre en Ecuador.

El código las trataba igual, con la hora local del servidor. Hasta el 30 de noviembre de 2026 el servidor usaba UTC y las fechas de calendario coincidían. El cambio #41 fijó `process.env.TZ = "America/Guayaquil"` (`src/instrumentation.ts:10`): corrigió los momentos reales y desplazó los días 1 al mes anterior. El error afecta a todos los días 1; en enero cambia además el año.

### Regla adoptada

El significado depende del campo, no de la hora guardada. Está en `src/lib/finance-periods.ts` y no depende de la zona del proceso.

| Tipo | Campos | Regla |
|---|---|---|
| A. Fecha de calendario | `Expense.date`, `Invoice.generatedAt`, `Invoice.dueDate` | Medianoche UTC exacta = ese día en cualquier zona. Con hora (registros antiguos) = momento en Ecuador |
| B. Momento real | `Transaction.createdAt`, `paidAt`, `publishedAt`, `startTime` | Día de Ecuador (UTC-5) |
| C. Período financiero | `year` + `month` en cierres, excepciones, distribuciones y fondo | Se compara por año y mes, nunca solo por mes |

Los rangos son `[inicio, fin)`: cada registro pertenece a un solo período.

## Problemas encontrados y corregidos

### Críticos: cambian dinero o informes financieros

| # | Problema | Origen | Corrección |
|---|---|---|---|
| 1 | Un gasto del 1 de enero se contaba en diciembre en utilidades, caja, liquidación, reportes y alertas. El resumen mensual lo asignaba bien, así que las pantallas se contradecían | `finance-profit-service.ts:23`, `finance-reporting-service.ts:262,272,918,1056`, `finance-actions.ts:1262,1321`, `finance-alerts-actions.ts:308`, `finance-monthly-close-service.ts:94`, `client-actions.ts:998` | `calendarDateWhere` en todos los reportes |
| 2 | Una factura pagada con fecha 1 de enero saldaba diciembre y dejaba enero como deuda | `finance-transaction-service.ts:651` | Período de calendario por factura |
| 3 | Editar o cambiar en lote de pendiente a pagado no guardaba fecha de cobro; el dinero quedaba en el mes de registro | `finance-transaction-service.ts:124`, `finance-actions.ts:782` | `paidAtChange`: registra, conserva o borra la fecha según el cambio de estado |
| 4 | Volver a marcar una factura como pagada sustituía su fecha de cobro | `finance-invoice-service.ts:73` | Solo se escribe al pasar a pagada |
| 5 | Dos clics simultáneos cobraban dos veces la misma mensualidad | `finance-actions.ts:344` | Transacción con bloqueo por cliente y mes |
| 6 | Dos clics simultáneos pagaban dos veces una distribución de utilidades | `finance-profit-service.ts:406` | Cambio de estado condicionado |
| 7 | Dos movimientos simultáneos del fondo partían del mismo saldo y uno se perdía | `finance-emergency-fund-service.ts:120,284` | Bloqueo y saldo leído dentro de la transacción |
| 8 | Subir la tarifa en enero encarecía la deuda de diciembre sin pagar | `client-actions.ts:61` | Se congelan todos los meses ya generados |
| 9 | Si fallaba guardar un movimiento, la acción respondía éxito y la cola sin conexión lo descartaba: **pérdida silenciosa** | `finance-actions.ts:568` | El fallo se propaga y el movimiento sigue en cola |
| 10 | El cobro mensual programado se duplicaba si el proceso corría dos veces a la vez | `finance-logic.ts:105` | Bloqueo por cliente y mes |

### Altos

| # | Problema | Origen | Corrección |
|---|---|---|---|
| 11 | Una fecha imposible o un período futuro se guardaban como hoy | `finance-transaction-service.ts:35`, `finance-actions.ts:331` | Se rechazan con un mensaje |
| 12 | La caja del mes usaba la fecha de devengo y no coincidía con tesorería | `finance-actions.ts:1250` | Fecha real de cobro |
| 13 | Asistente y resumen diario omitían facturas sin `paidAt`, pagos tardíos y gastos del día 1 | `assistant/analysis-tools.ts:161,176`, `assistant/digest.ts:55-58`, `assistant/tools.ts:240` | Mismo criterio que el resumen mensual |
| 14 | Una factura vencía y se avisaba un día antes | `finance-cobranza-service.ts:19,81` | Vence al terminar su día en Ecuador. Se mantiene la espera de 72 horas |
| 15 | Si la medianoche pasaba durante la emisión, la fecha de la factura SRI no coincidía con la de su clave de acceso | `facturacion/invoice-service.ts:109,244` | Ambas usan el mismo instante |
| 16 | Si fallaba leer las excepciones de cobro, se seguía como si no hubiera: clientes exonerados aparecían como deudores | `finance-transaction-service.ts:359`, `finance-logic.ts:37` | El error se muestra y el proceso se detiene |
| 17 | Los reembolsos pendientes del panel solo incluían el mes en curso: al cambiar de mes dejaban de verse, aunque seguían guardados | `finance-reporting-service.ts:521` | Se muestra todo lo que se debe hoy |
| 18 | Las horas trabajadas la noche del 31 contaban para enero y los días de la semana salían corridos | `time-tracking.ts:378,495` | Calendario de Ecuador |

### Medios

| # | Problema | Origen | Corrección |
|---|---|---|---|
| 19 | El creador masivo asignaba siempre el año actual: "5 de enero" escrito en diciembre quedaba en enero pasado | `bulk-task-creator.tsx:107` | Sin año se elige la fecha más próxima y el año siempre se muestra. Un año escrito se respeta |
| 20 | En enero, el panel financiero solo cargaba enero y no podía compararlo con diciembre | `app/finance/page.tsx:57` | Carga al menos seis meses |
| 21 | Las partes de un gasto compartido podían guardarse a medias | `finance-expense-service.ts:28` | Una sola transacción |
| 22 | Fechas de gastos y facturas mostradas un día antes según el navegador | Tablas de finanzas, cliente y factura SRI | Formato de calendario |
| 23 | Los datos sin conexión aplicaban otro criterio de mes | `finance-offline-projections.ts:186` | Mismos períodos que el servidor |
| 24 | El correo de la factura podía mostrar el día siguiente | `sri/email-service.ts:106,157` | Fecha de Ecuador |

## Revisado sin necesidad de cambios

- **Secuenciales SRI.** Hay un contador por tipo, establecimiento y punto de emisión, sin año. Continúa: probado `001-001-000001236` el 31 de diciembre y `001-001-000001237` el 1 de enero, y tres emisiones simultáneas con números distintos.
- **Aislamiento SRI.** La base separada y el bloqueo del ambiente 2 no se tocaron.
- **Fondo de emergencia.** El saldo sale del último movimiento, sin importar el año.
- **Calendario y tareas.** Las tareas sin terminar se arrastran al mes actual. Las publicaciones programadas conservan su fecha.
- **WhatsApp, métricas de Meta y recordatorios de rodaje.** Usan hora de Ecuador y claves con año o por registro.
- **Año fijo en el código.** No hay lógica que dependa de 2026.

## Riesgos pendientes

| Riesgo | Efecto | Recomendación |
|---|---|---|
| El certificado de firma SRI vence durante 2027 | No se podrá firmar | Renovarlo antes de su vencimiento |
| Tarifa de IVA (código 4, 15 %) para 2027 | Sin verificar con el SRI. No se cambió ninguna regla fiscal | Confirmar con el contador |
| Reintento sin conexión tras perder la respuesta al **crear** un movimiento | Posible duplicado. Ya existía | Requiere una columna de idempotencia |
| Dos abonos parciales idénticos y simultáneos | No se distinguen de dos abonos reales | Revisión manual |
| El aporte automático al fondo falla desde el cron por falta de sesión | No se aporta solo. Ya existía | Registrarlo a mano o autorizar el cambio |
| Trabajos SRI interrumpidos quedan en `RUNNING` | Requieren intervención. Ya existía | Vigilar la cola |
| Si falla la creación de una factura SRI, su número queda sin usar | Hueco en la numeración. Ya existía | Conocerlo para el control tributario |
| Eliminar un cliente borra sus movimientos | Pérdida de historial por acción manual. Ya existía | Pasarlo a inactivo |
| La cartera al cierre de un mes pasado usa el estado de pago de hoy | No es una foto histórica exacta. Ya existía | Usar el cierre mensual |
| La exportación CSV del panel incluye solo los cinco primeros clientes | Archivo incompleto. Ya existía | Decidir si debe incluir todos |
| Panel nativo de iOS, hoy desactivado, no interpreta fechas con milisegundos | Mostraría "Sin fecha" | Corregir antes de activarlo |

### Cifras que cambiarán al publicar

- Los gastos del día 1 vuelven a su mes, así que cambian los meses ya revisados desde el 30 de noviembre.
- La caja de meses pasados pasa a usar la fecha real de cobro cuando existe.
- La rentabilidad global incluye todos los gastos del mes. Antes omitía los no marcados como reembolsados, incluidos los que paga la empresa.
- Las distribuciones aprobadas o pagadas **no** se recalculan.

## Datos históricos

No se corrigió ningún registro. `scripts/diagnose-year-rollover.mjs` busca casos ambiguos dentro de una transacción `READ ONLY` y no muestra nombres ni credenciales. **No se ejecutó en producción**: requiere autorización.

| Hallazgo posible | Propuesta |
|---|---|
| Pagado sin fecha de cobro | Sigue contando en su mes de registro. Completar la fecha solo con comprobante |
| Cobro programado del día 1 a medianoche UTC | Revisar uno por uno el mes que corresponde |
| Distribución aprobada con gastos mal asignados | Informar la diferencia y compensarla en un mes abierto, sin tocar la aprobada |
| Posible cobro duplicado | Confirmar con el banco antes de anular |
| Salto en el saldo del fondo | Registrar un ajuste documentado; no editar movimientos |

## Bases de datos y respaldos

| Elemento | Estado |
|---|---|
| Restricciones únicas: distribución por mes, excepción y cierre por cliente y mes, secuencial SRI | Presentes en el esquema |
| Importes | Se guardan como `Float` y se redondean a centavos al calcular. Sin cambios |
| Respaldo de la base principal | Existe una copia cifrada con restauración comprobada, de octubre de 2026. **Hace falta una nueva** |
| Respaldo del libro SRI | **NO VERIFICADO** |
| Retención y recuperación a un punto en el tiempo en Neon | **NO VERIFICADO**. Sin acceso autorizado a la consola |
| Conexiones | `DATABASE_URL`, `DATABASE_URL_UNPOOLED` y `SRI_DATABASE_URL` |

## No verificado

- Datos reales de producción.
- App de iOS en un dispositivo. Es un contenedor web, así que recibe estas correcciones al publicar.
- Ejecución real de los cron y de los workers desplegados.
- Emisión real ante el SRI. No se envió ningún documento.
- Tarifa de IVA y normativa de 2027.

## Matriz final

| Módulo | Estado inicial | Corrección | Pruebas | Estado final |
|---|---|---|---|---|
| Cobranza | 🔴 | Período por mensualidad, sin doble cobro, tarifas congeladas | Integración, 4 zonas | 🟢 |
| Gastos | 🔴 | Día de calendario en todos los reportes | Integración y unitarias | 🟢 |
| Ingresos | 🔴 | Fecha de cobro registrada y conservada | Integración, 4 zonas | 🟢 |
| Honorarios | 🔴 | Devengo en su mes, caja al pagar | Integración, 4 zonas | 🟢 |
| Utilidades | 🔴 | Mes correcto y un solo pago | Integración y concurrencia | 🟢 |
| Tesorería | 🔴 | Caja por fecha real | Simulación | 🟢 |
| Fondo de emergencia | 🔴 | Movimientos en serie | Concurrencia | 🟡 El aporte automático por cron sigue sin funcionar |
| Reembolsos | 🔴 | Se conservan sin importar el mes | Simulación | 🟢 |
| Facturación SRI | 🔴 | Fecha igual a la clave de acceso | Integración sin envío | 🟡 Falta redesplegar el worker y confirmar el IVA |
| Clientes | 🔴 | Cambio de tarifa sin efecto retroactivo | Integración | 🟢 |
| Contenido | 🔴 | Año correcto en el creador masivo | Unitarias e integración | 🟢 |
| Calendario | 🔴 | Mes de Ecuador en el tablero | Integración | 🟢 |
| Automatizaciones | 🔴 | Cobros y avisos sin duplicados | Integración | 🟡 Ejecución real no observada |
| iOS | ⚪ | Recibe las correcciones web | Sin dispositivo | ⚪ |
| Integraciones | 🟡 | Asistente con las mismas cifras | Integración del asistente; Meta y WhatsApp por lectura y suite existente | 🟡 |
| Base de datos | 🟡 | Sin migraciones; diagnóstico disponible | Esquema validado | 🟡 Datos reales sin diagnosticar |
| Respaldos | 🟡 | Ninguna: acción del propietario | Lectura de copias locales | 🟡 Falta una copia nueva; SRI sin verificar |
