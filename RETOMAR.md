# Estado actual — 18 de octubre de 2026

## Primera versión local terminada

Abrir: http://localhost:3210
Lanzar: npm run dev o Iniciar.command. Detener: Ctrl+C.
Guía completa: docs/GUIA.md.

El usuario pidió construir un bot para administración de consorcios, con
reclamos por WhatsApp y Gmail, Trello, Calendar, personal autorizado, aprobación
al grupo de empleados antes de contactar al plomero y conciliación/expensas.
Eligió probar OpenRouter con DeepSeek V4.1 Flash por open-inference/fp4.
La clave está configurada solo en .env local; nunca imprimirla ni copiarla.

## Implementado

- Panel responsive y simulador como cliente o empleado.
- OpenRouter mediante AI SDK, con proveedor fijo y sin fallback; Gemini opcional.
- Sin clave o con AI_PROVIDER=demo, respuestas por reglas explícitas.
- Reclamos, prioridad, actualización por origen/hilo y permisos por identidad.
- Incidentes de agua preparan una solicitud de contacto al plomero.
- Autorización administrativa única, con vencimiento; no autoriza gastos.
- Mensaje copiable al grupo: entrega manual, sin fingir soporte oficial.
- Adaptadores para Trello, Gmail OAuth, Calendar freebusy/eventos y WhatsApp HMAC.
- Recepción durable de WhatsApp antes del ACK, worker y fallos revisables.
- Bandeja de salida: pendiente, simulado, bloqueado, incierto y confirmado.
- Conciliación CSV, referencias verificadas, sugerencias por centavos, parciales,
  duplicados y movimientos sin identificar.
- Cuentas corrientes, prorrateo, ajustes explícitos, recargos de prueba, cierre
  auditado, boletas PDF, correos preparados y portal local por token.
- Altas de consorcios/unidades/empleados, configuración y respaldo JSON.
- SQLite persistente y superficie eve interna protegida, sin herramientas de
  shell/archivos/pagos. Sandbox JS local para compilar sin contenedores pagos.

## Verificación

- npm run check: pasó.
- npm run typecheck: pasó; corregido attributes del autenticador.
- npm test: 25 pruebas pasaron (incluye ruta OpenRouter y formato monetario).
- npm run verify: pasó HTTP y navegador con base temporal; escritorio, móvil,
  formulario -> API -> registro visible, chat y navegación sin errores JS.
- npm run build: compilación eve verificada; revisar resultado del último build
  si esta conversación se interrumpe justo durante su ejecución.
- Boleta PDF renderizada e inspeccionada. Poppler en este Mac necesita un
  fontconfig local que señale /System/Library/Fonts/Supplemental.
- Se corrigió recargo que dependía del orden de carga, paginación Gmail, ACK
  de WhatsApp, agenda del modelo y desborde móvil.
- Capturas/PDF de QA: test-results (ignorados en Git).

## Configuración y límites

.env existe con permisos 600 y está ignorado por Git; nunca imprimirlo.
AI_PROVIDER=openrouter, OPENROUTER_MODEL=deepseek/deepseek-v4.1-flash,
OPENROUTER_PROVIDER=open-inference/fp4. La clave fue validada (HTTP 200).
La primera prueba conversacional agotó 45 s; timeout aumentado a 90 s.
Prueba real con herramientas exitosa: consulta de cuenta y registro de reclamo,
4 llamadas a OpenInference, costo informado USD 0,0003175048.
Se detectó confusión entre centavos y pesos: se corrigió la herramienta para
entregar importes formateados y la respuesta contable se renderiza en servidor,
incluidos identificadores de boleta. Reprueba de saldo formateado exitosa
(USD 0,0001197232); comprobación final del render determinista exitosa
(USD 0,0001315432), saldo $100.000,01 e identificador FAC-202608-3001 correctos.
Las llamadas exitosas registradas sumaron USD 0,0005687712, sin incluir el
intento que agotó el timeout (su costo no fue recuperado).
Servidor local reiniciado y activo con la corrección.
La prueba usa una base en memoria y solo datos ficticios.
INTEGRATIONS_MODE=demo, AUTO_DISPATCH=false; ningún envío real realizado.

Grupos de WhatsApp: compatibilidad oficial del grupo real pendiente; entrega
manual. La web actual no está conectada: se entrega portal local. Falta un
extracto real para confirmar referencias por unidad/alias del mismo consorcio.
La regla contable propuesta necesita revisión del contador. No hay categorías
particulares de expensas ni contabilidad fiscal.

El panel era entonces una consola administrativa local con simulación de roles, no un
login multiusuario de producción (ver “Login por persona”). APP_ADMIN_TOKEN debe configurarse antes de
exponer por túnel/proxy. Faltan OAuth guiado, autenticación individual, tablas
relacionales para escalar, backup/restauración operativa y despliegue.

## Siguientes pasos útiles

1. Que el usuario pruebe OpenRouter desde Probar asistente.
2. Recibir un extracto de ejemplo anonimizado y validar reglas con contador.
3. Configurar cuentas reales y probar cada integración de forma controlada.
4. Resolver transporte del grupo de empleados y conexión de la web existente.

No hay automatizaciones, despliegues ni commits propios creados. Las pruebas
no alteraron la base del panel: usaron bases temporales separadas.

## Corrección posterior: solicitar contacto a proveedor

Se reprodujo y corrigió que reutilizar una solicitud pendiente no restauraba
el estado del reclamo cuando había vuelto manualmente a Nuevo. Ahora pasa a
pendiente_autorizacion, registra la transición y encola actualización de Trello,
sin duplicar la autorización ni contactar al proveedor. Una autorización ya
aprobada conserva el estado del reclamo; el panel lo informa explícitamente.
El botón Solicitar contacto abre el formulario; Crear solicitud confirma la
operación. Se aclaró este paso y el resultado en el panel. Botones auxiliares
del formulario tienen type=button explícito.
Validado con 27 pruebas y navegador: creación, reutilización pendiente,
contacto ya autorizado y estado visible. Base del usuario conservada.

## Corrección posterior: reclamos desde Probar asistente

El usuario confirmó que hablaba del simulador, no de WhatsApp real. Credenciales
WhatsApp siguen vacías; los envíos externos permanecen demo. En las sesiones
se comprobó que el modelo pedía verificar una unidad ya conocida y después
respondía con el saldo en lugar de registrar la inundación.
Se agregó contexto explícito de la unidad/consorcio verificados e instrucciones
para registrar el problema en el mismo turno antes de pedir detalles.
registrar_reclamo permite omitir unitId para clientes, lo vincula al verificado
y cada turno lleva un sourceId para no duplicar por repetición de herramientas.
Las confirmaciones de alta se renderizan desde resultados reales de herramientas
y la respuesta incluye claims con id, unidad, estado y prioridad.
El chat muestra Ver REC-xxxx y abre el reclamo cambiando al consorcio correcto;
antes, reclamos creados en Torre Norte podían ocultarse al filtrar Porres.
28 pruebas y verificación en navegador pasaron. Prueba real OpenRouter con base
en memoria: inundación tras saldo crea al primer mensaje y ampliación conserva
el mismo reclamo. Tercer caso de unidad 3001 también pasó sin pedir identidad
ni unidad nuevamente. Servidor local reiniciado. Datos del panel conservados.
Script de reproducción: node scripts/test-complaints.mjs --live (consume API).

## Credenciales de Trello configuradas

API key y token guardados solo en .env ignorado, permisos 600. No imprimirlos.
Autenticación real validada (HTTP 200) y lectura de tableros/listas exitosa.
Destino de nuevos reclamos: tablero Consorcios, lista Lista de tareas
(TRELLO_LIST_ID, guardado solo en .env). También existen En proceso y Hecho.
INTEGRATIONS_MODE=demo y AUTO_DISPATCH=false se conservan; no se crearon ni
modificaron tarjetas. Servidor debe recargarse tras cambios de .env.

## Tablero Trello preparado (pedido explícito del usuario)

Se modificó el tablero real Consorcios (enlace y IDs guardados solo en la
configuración local, fuera del repositorio), que estaba vacío. Se reutilizaron y renombraron las 3 listas originales y se
crearon 2: Nuevos, Espera autorización, En atención, Espera al cliente, Resueltos.
Etiquetas: Prioridad normal (verde), alta (naranja), crítica (rojo).
Se agregó guía de uso a la descripción del tablero. No se crearon tarjetas.
Mapeo verificado por lectura real, guardado en .env ignorado: TRELLO_BOARD_ID,
TRELLO_LIST_IDS (JSON por estado), TRELLO_PRIORITY_LABEL_IDS (JSON por prioridad).
TRELLO_LIST_ID conserva el ID de Nuevos para compatibilidad.
El adaptador crea/mueve tarjetas según el estado actual y actualiza prioridad
conservando otras etiquetas. Incluye consorcio/unidad en título y descripción.
Resolver una aprobación también encola la actualización a En atención.
Dirección única app → Trello; mover en Trello no actualiza la app.
INTEGRATIONS_MODE=demo y AUTO_DISPATCH=false se conservan. Servidor reiniciado.
30 pruebas pasaron, incluyendo ciclo de tarjeta por 5 estados con API simulada,
y verificación HTTP/navegador completa. No se probó una publicación de reclamo
real porque el usuario pidió preparar el tablero, no activar envíos.
Script: node scripts/prepare-trello.mjs ID_TABLERO --apply (modifica tablero y .env).

## Trello ACTIVADO por pedido explícito posterior del usuario

Estado vigente (reemplaza las notas anteriores sobre Trello simulado):
TRELLO_MODE=live, TRELLO_AUTO_DISPATCH=true. INTEGRATIONS_MODE=demo y
AUTO_DISPATCH=false conservan WhatsApp/Gmail/Calendar simulados y manuales.
Worker independiente procesa Trello cada 3 s, sin procesar otros servicios.
REC-1006 publicado y verificado en el tablero y la lista correctos.
Los otros pendientes de Trello (REC-1003, 1004 y 1005) también fueron confirmados.
No se enviaron correos ni mensajes a proveedores.
Panel informa Trello activo, automático y resto simulado; refresca pendientes
de Trello y el asistente distingue cola automática de modo simulado.
31 pruebas y verificación HTTP/navegador con base temporal pasaron.
Se verificó por API la tarjeta real de REC-1006. Servidor activo con esta config.
Respaldo al activar: data/backups/trello-activation.json, ignorado en Git.

## P0: base endurecida (26 de noviembre de 2026)

Se versionó la aplicación completa: hasta ahora todo `src/`, `public/`, `docs/`,
`scripts/` y `agent/tools/` estaba sin commitear. Rama `chore/p0-hardening`.
Autor de commits configurado localmente como el del commit inicial; cambiarlo si
se publica el repositorio.

- Corregido un bug real: `updateClaim` y el restablecimiento de autorización usaban
  el `updatedAt` en milisegundos como clave del outbox, así que dos cambios en el
  mismo milisegundo descartaban el segundo envío a Trello. Ahora el reclamo lleva
  una revisión monótona y todas las claves la usan. Test de regresión incluido.
- Al cerrar, el store vuelca el WAL. La base anterior tenía 959 KB de WAL sin
  checkpoint: copiar solo el `.sqlite` habría perdido casi todo el estado.
- `data/consorcio.sqlite` es la única base canónica. Los `consorcio N.sqlite-wal/-shm`
  sin archivo principal se movieron a `data/archive/orphans/`. Respaldo previo en
  `data/archive/2026-11-26-pre-p0/`.
- Restauración real: `scripts/restore.mjs` valida, respalda y escribe con `--yes`.
  Probado con round-trip exportar → mutar → restaurar → comparar.
- Almacenamiento migrado de un documento JSON en una fila a una fila por entidad
  (`entities`, `documents`, `meta`). La base existente se migró con paridad
  verificada y la tabla anterior queda como `state_legacy`. La forma de documento
  se reensambla en memoria, así que el dominio no cambió.
- Verificación: `npm run check`, `npm run typecheck`, `npm test` (40/40) y
  `npm run verify` (HTTP y navegador con base temporal) pasaron.

## P1: portal del vecino con identidad propia (27 de noviembre de 2026)

Rama `p1-vecino`. El vecino entra en `/portal` con el código de su unidad y un
código de acceso de un solo uso que genera la administración desde Cuenta
corriente. La sesión es propia (cookie HttpOnly, SameSite=Strict, token hasheado en
`auth_sessions`, 12 h, cierre de sesión) y no reutiliza `APP_ADMIN_TOKEN`.

El portal muestra saldo, movimientos, boletas y reclamos de esa unidad. Permite
registrar un reclamo y avisar un pago. El aviso queda `pending_review`, visible en
Conciliación, y no toca el libro mayor ni el saldo: la acreditación sigue saliendo
del extracto.

Ninguna ruta del portal recibe la unidad desde el cuerpo del pedido: sale de la
sesión. El canal de entrega del código es manual porque WhatsApp y Gmail siguen en
modo demo (spec S6). Códigos y sesiones no viajan en el estado ni en el respaldo.

Verificación: 59 pruebas, `check`, `typecheck` y `verify` con HTTP y navegador
(incluida la vista móvil del portal) pasaron.

## P1.2: cobranza activa y extractos por correo (27 de noviembre de 2026)

Rama `p1-cobranza`. "Preparar recordatorios" en Conciliación arma un mensaje por
unidad con saldo registrado positivo (período, saldo, vencimientos, alias). Queda en
la bandeja de salida, se copia desde ahí y no se duplica en el día. No toca la cuenta
corriente: solo informa lo registrado.

"Importar extractos de Gmail" toma el CSV del cuerpo de los correos de
`GMAIL_STATEMENT_QUERY` y lo procesa con el importador existente, exigiendo
`GMAIL_STATEMENT_BUILDING_ID` y `INTEGRATIONS_MODE=live`. Una planilla con una fila
inválida se rechaza completa; los correos procesados se recuerdan en
`statementImports`. No lee adjuntos PDF.

Verificación: 85 pruebas, `check`, `typecheck` y `verify` con HTTP y navegador.

## P1.3: PIN del vecino y sesión de 30 días (27 de noviembre de 2026)

Rama `p1-portal-pin`. El código de alta sigue existiendo, pero ahora sirve para que
el vecino elija un PIN de 6 dígitos en ese mismo paso. Después entra con unidad + PIN
y no depende de la oficina. El PIN se guarda con sal y scrypt; cinco intentos
fallidos bloquean dos minutos sin borrarlo. La sesión pasa de 12 horas a 30 días con
renovación deslizante (una escritura por día como máximo).

El panel muestra si la unidad tiene PIN y el último acceso, y permite revocar todas
las sesiones sin tocar el PIN. Un PIN olvidado se reemplaza con un código de alta
nuevo; un PIN inválido no consume el código.

El link mágico por WhatsApp quedó documentado en `docs/GUIA.md` como alternativa
futura, sin implementar: depende de un canal de entrega real, así que el PIN se
conserva como respaldo.

Defecto corregido antes de cerrar: `/api/portal/revoke` entraba por la rama del
vecino por el prefijo de ruta y quedaba sin la verificación de administración.

Verificación: 96 pruebas, `check`, `typecheck` y `verify` con HTTP y navegador.

## Revisión general de código (28 de diciembre de 2026)

Corregido, con pruebas en `tests/review-fixes.test.mjs`, `tests/portal-http.test.mjs`
y `scripts/verify.mjs`:

- "Gastos" ya no se clasifica como incidente de gas; "pérdida de gas", "olor fuerte a
  gas" y similares ahora son críticos. Ampliar un reclamo puede subir su prioridad.
- Un pago de un período cerrado ya no cancela toda la imputación automática.
- No se registran recargos de $0,00 a quien pagó en término.
- El portal mostraba los movimientos un día antes y de noche proponía la fecha de
  mañana. La liquidación proponía vencimientos fijos de octubre de 2026.
- La renovación de la sesión del vecino ahora también renueva la cookie, que se marca
  `Secure` detrás de un proxy HTTPS.
- Con Google Calendar conectado se ofrecen horarios más allá de los 12 primeros.
- Los parámetros de plantilla de WhatsApp se envían sin saltos de línea.

Circuito de pagos completado: un ingreso ajeno se descarta con motivo, un pago de un
período cerrado se acredita como ajuste con fecha actual sin tocar el cierre, y los
avisos del portal pueden marcarse como revisados. Las tres acciones requieren
administración o contaduría y quedan auditadas. Pruebas en
`tests/payment-resolution.test.mjs`. El criterio de ajuste debe validarlo el contador.

## Gastos con detalle en la boleta (28 de diciembre de 2026)

Rama `feat/expense-detail`. Los gastos suman rubro, proveedor y comprobante, y se
corrigen o eliminan hasta emitir su período. El detalle por rubro aparece en una página
adicional del PDF y en el portal. La boleta guarda al emitirse el porcentaje de la
unidad y si lleva la leyenda de prueba (`settings.testInvoices`). Los rubros están en
`src/expenses.mjs`; no hay prorrateo distinto por rubro. Pruebas en
`tests/expenses.test.mjs`.

## Varios proveedores por especialidad (28 de diciembre de 2026)

Misma rama. Alta, edición y baja lógica (`active`) de proveedores, y sugerencia por
palabras clave en `src/providers.mjs`, calculada al leer el estado y nunca guardada. La
solicitud automática sigue limitada a incidentes de agua. Se quitaron `providerPhone` y
`providerConsent` de `/api/settings`, que ahora los rechaza; se usa `/api/providers`. Pruebas en
`tests/providers.test.mjs`.

## Modo presentación (28 de diciembre de 2026)

Misma rama. `npm run demo` levanta `scripts/demo.mjs` en el puerto 3211 con
`data/presentacion.sqlite`. `src/presentation.mjs` genera el historial con las reglas
reales del dominio y un reloj simulado, y fija el entorno con todos los servicios
externos apagados. Se niega a reemplazar una base que no sea de presentación. Comprobado
con el `.env` local, que tiene Trello activo: el reclamo nuevo no salió y la base
habitual no cambió. Pruebas en `tests/presentation.test.mjs`.

Con esto termina lo necesario para mostrarlo desde esta computadora.

## Login por persona (28 de diciembre de 2026)

Rama `feat/staff-login`. `src/staff-auth.mjs` guarda cuentas, códigos y sesiones en tablas
propias (`staff_credentials`, `staff_invites`, `staff_sessions`), fuera del estado y del
respaldo. Sin cuentas todo sigue igual que antes, incluida la presentación. Con la primera
cuenta, que debe ser de administración, `APP_ADMIN_TOKEN` deja de abrir el panel y
`src/server.mjs` toma el actor de la sesión e ignora el que declare el navegador. El
simulador del asistente no permite actuar como otra persona de la oficina. Baja lógica en
`PATCH /api/staff/:id`; recuperación con `npm run acceso`. Pruebas en
`tests/staff-auth.test.mjs`.

## Publicación y respaldos (28 de diciembre de 2026)

Rama `feat/hosting`. `compose.yaml` levanta Caddy (HTTPS automático) y la app, que no
publica ningún puerto (`LISTEN_HOST` solo se cambia ahí). `src/backup.mjs` hace una copia SQLite diaria
en `data/backups`, conserva 14 y restaura con `npm run respaldo`; `AUTO_BACKUP=false` lo
apaga. `src/attempts.mjs` limita fallos por conexión (en memoria) y los bloqueos por cuenta
y por unidad se duplican hasta una hora. Una petición con `X-Forwarded-For` nunca cuenta
como local. Probado con contenedores reales y certificado interno en una copia aislada; no
se publicó en ningún servidor. Guía en `docs/PUBLICAR.md`, pruebas en `tests/hosting.test.mjs`.

## Oficina vacía (28 de diciembre de 2026)

`npm run oficina` (`src/office.mjs`) crea una base sin datos ficticios y muestra el código de
la primera cuenta; `--reemplazar` pasa por la misma restauración que los respaldos.
`settings.office` marca esas bases: el panel no menciona ni ofrece datos de ejemplo.
Pruebas en `tests/office.test.mjs` y el recorrido completo en `scripts/verify.mjs`.

El plan del MVP queda completo. Para publicar faltan servidor y dominio, y programar la
descarga de respaldos a otro lugar.
