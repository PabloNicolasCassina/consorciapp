# Consorcio — primera versión local

Panel para reclamos, autorizaciones, agenda, conciliación y expensas, con IA
opcional. Incluye datos ficticios y empieza sin envíos externos reales.

## Abrir

Desde la carpeta del proyecto, con las dependencias ya instaladas:

```sh
npm run dev
```

Abrir **http://localhost:3210**. En Mac también se puede ejecutar
`Iniciar.command`. Para detener: Ctrl+C. Se requiere Node 24+; el lanzador puede
usar el runtime de Codex de esta computadora si el Node del sistema es anterior.
En una instalación nueva: `pnpm install --frozen-lockfile`, con Node 24+.

Los registros se conservan en `data/consorcio.sqlite`, con una fila por entidad
(reclamos, boletas, asientos y demás colecciones). Configuración permite exportar
un respaldo JSON: ese archivo es la copia canónica.

Restaurar un respaldo:

```sh
node scripts/restore.mjs consorcio-backup.json          # valida y muestra el plan
node scripts/restore.mjs consorcio-backup.json --yes    # reemplaza el estado
node scripts/restore.mjs respaldo.json --db copia.sqlite # otra base, para probar
```

Sin `--yes` valida y sale con código 2 sin escribir. La restauración comprueba la
forma del archivo, guarda el estado actual en `backups/pre-restore-<fecha>.json`
junto a la base destino y recién después escribe. Una base del formato anterior se
migra sola al abrirla y la tabla vieja queda como `state_legacy`. Al cerrar, el WAL
se vuelca en el archivo principal: si el proceso se interrumpió, abrir y cerrar una
vez antes de copiar `data/`. `data/archive/` y `data/backups/` son locales y no se
versionan.

## Empezar con la oficina vacía

Una base nueva trae datos ficticios. Para crear una sin ellos, con la aplicación detenida:

```sh
npm run oficina -- --nombre "Nombre y apellido" --whatsapp 5493511234567
```

Muestra el código para crear la primera cuenta, de administración. Si la base ya existe no
la toca: con `--reemplazar` la guarda en `data/backups` y empieza de cero.

El Resumen indica los primeros pasos: agregar el consorcio y sus unidades, hasta que las
participaciones sumen 100%. El equipo y los proveedores se cargan en Configuración. Si una
unidad ya debía, registrá ese saldo en Unidades → Cuenta corriente → Ajuste revisado. Las
unidades se cargan de a una.

## Modo presentación

```sh
npm run demo
```

Abrir **http://localhost:3211** (en Mac también `Presentacion.command`). Usa una base
propia, `data/presentacion.sqlite`, y otro puerto: la base habitual no se abre y las dos
pueden estar en marcha a la vez. Trello, WhatsApp, Gmail y Calendar quedan apagados
aunque `.env` los active.

**Cada arranque borra lo hecho en la presentación anterior** y genera datos nuevos con
fechas relativas a hoy. Opciones: `npm run demo -- --continuar` conserva los datos de la
última vez y `npm run demo -- --sin-ia` usa las reglas locales. Sin esa opción el
asistente usa la IA de `.env`, necesita internet y consume saldo.

Incluye 20 unidades, 6 proveedores, morosos, períodos cerrados y 9 reclamos. Recorrido
sugerido en Porres:

1. Autorizaciones: aprobar el contacto por la filtración.
2. Reclamos: abrir el del ascensor y solicitar contacto; sugiere al proveedor.
3. Conciliación → Importar extracto → Usar extracto de ejemplo, e imputar coincidencias.
   Quedan tres por revisar: un pago de 3010 sin identificador, uno redondeado de 3004 y
   un interés bancario para descartar. El filtro de movimientos permite ver solo esos.
4. Expensas: cerrar el período emitido, preparar la liquidación del mes anterior, cuyos
   gastos ya están cargados, y abrir un PDF.
5. Portal del vecino: http://localhost:3211/portal, con la unidad y el PIN ficticios que
   muestra la terminal al arrancar.

Torre Norte muestra el caso siguiente: boletas ya emitidas que todavía no vencieron.

## Conectar OpenRouter

Editar `.env` local (copiar `.env.example` si aún no existe):

```dotenv
AI_PROVIDER=openrouter
OPENROUTER_API_KEY=tu_clave
OPENROUTER_MODEL=deepseek/deepseek-v4.1-flash
OPENROUTER_PROVIDER=open-inference/fp4
INTEGRATIONS_MODE=demo
AUTO_DISPATCH=false
```

Reiniciar la aplicación. El panel indicará “OpenRouter configurado”. La clave
se lee solo en el servidor y `.env` está excluido de Git. La ruta acepta
únicamente el endpoint indicado y desactiva proveedores alternativos. Si no
está disponible, se informa el error; no se cambia de proveedor silenciosamente.
El razonamiento extendido está desactivado para esta prueba. El agente puede
demorar hasta 90 segundos por turno. Los saldos, movimientos e identificadores
de boletas consultados se presentan directamente desde los datos del sistema,
con importes ya formateados en pesos.

La IA procesa mensajes y puede usar las herramientas autorizadas aunque los
envíos de WhatsApp, Gmail, Trello y Calendar sigan simulados. “Configurado”
indica que existe una clave; la disponibilidad se comprueba al hacer una consulta.
Usar datos ficticios durante las pruebas. Una llamada real consume saldo de
OpenRouter. Para repetir una prueba pequeña con base temporal en memoria:

```sh
node scripts/test-openrouter.mjs --live
```

Ese comando consulta una cuenta y registra un reclamo ficticio; no modifica la
base del panel ni envía mensajes a clientes. Las pruebas habituales (`npm test`
y `npm run verify`) no consumen la API.

Para volver a Gemini: `AI_PROVIDER=gemini`, `GEMINI_API_KEY` y `GEMINI_MODEL`.
Con `AI_PROVIDER=demo`, o sin la clave del proveedor seleccionado, el chat usa
reglas para probar reclamos, saldos y horarios, sin comprensión general del lenguaje.

## Probar un reclamo y la autorización

1. Abrir Probar asistente y seleccionar Cliente · 3001.
2. Escribir “Hay una inundación en el baño de mi departamento”.
3. Se registra el reclamo, se prepara la sincronización con Trello y se genera
   una solicitud para contactar al plomero, sin autorizar gastos ni trabajos.
4. En Autorizaciones, copiar la solicitud y pegarla en el grupo de empleados.
   **La entrega al grupo es manual; no se implementó una conexión oficial al grupo.**
5. Como Administración, aprobar desde el panel. También se puede simular su
   número y escribir `AUTORIZAR approval_...` con el código exacto.
6. El contacto al proveedor queda en Configuración → Bandeja de salida.
   Simular envío no contacta ningún servicio. Las solicitudes vencen a las 24 h
   y una segunda respuesta no genera otro contacto.

### Proveedores

En Configuración → **Agregar proveedor** se cargan nombre, especialidad, WhatsApp y
consentimiento. Solo Administración puede agregarlos o editarlos. Quien cubre dos
especialidades se carga una vez por cada una. Desmarcar **Activo** lo da de baja: no
recibe solicitudes nuevas ni contactos en cola y conserva su historial. Una solicitud
pendiente de un proveedor dado de baja solo puede rechazarse.

Al solicitar contacto, el panel sugiere un proveedor según el texto del reclamo (gas,
ascensores, electricidad, plomería o cerrajería), con preferencia por quien registró
consentimiento. Es una sugerencia por palabras clave y se puede cambiar. Si no reconoce
la especialidad o falta un proveedor activo, lo avisa y no elige ninguno.

La solicitud **automática** sigue siendo solo para incidentes de agua no críticos. Un
contacto en cola se envía al número vigente del proveedor, no al que tenía al autorizar.

Los clientes solo consultan su propia unidad. Los incidentes críticos requieren
atención humana; no se resuelven asignándoles una cita automática.

## Portal del vecino

Cada unidad tiene un portal propio en `/portal`. El acceso tiene dos niveles:

- **Alta**: un código de un solo uso que genera la administración en Unidades →
  Cuenta corriente → **Código de acceso al portal**. Vence a los 15 minutos.
- **Uso habitual**: un PIN de 6 dígitos que el vecino elige en ese mismo paso. Desde
  ahí entra con su unidad y el PIN, sin molestar a la oficina.

Si olvida el PIN, la administración genera un código de alta nuevo y el vecino elige
otro en la misma pantalla. El código no se consume si el PIN elegido es inválido
(menos de 6 dígitos o predecible como 123456).

Cinco intentos fallidos bloquean el acceso dos minutos; ni el PIN ni el código se
borran. En el panel, la cuenta corriente muestra **si la unidad tiene PIN y el último
acceso**, y permite **Revocar sesiones**: cierra todos los dispositivos abiertos sin
tocar el PIN.

La sesión dura 30 días y se renueva sola al usarla, así que un vecino que entra cada
tanto no vuelve a loguearse. Es una cookie `HttpOnly`, `SameSite=Strict`, con el
token guardado como hash, y se puede cerrar desde el portal con **Salir**. Códigos,
PIN y sesiones viven en tablas aparte (`auth_codes`, `auth_credentials`,
`auth_sessions`) y no aparecen en el panel ni en el respaldo JSON.

El portal muestra solo la unidad de la sesión: saldo, movimientos, boletas en PDF y
reclamos. Permite registrar un reclamo y avisar una transferencia. **El aviso no
acredita**: queda pendiente de revisión en Conciliación, bajo "Avisos de pago de
vecinos", y la imputación sigue saliendo del extracto.

La entrega del código es manual porque WhatsApp y Gmail siguen en modo demo.

### Alternativa documentada: link mágico (no implementada)

Cuando WhatsApp esté en modo real, el PIN se puede reemplazar por un enlace de un
solo uso enviado al teléfono verificado de la unidad:

1. El vecino escribe su código de unidad.
2. El sistema le manda por WhatsApp un enlace con token de un solo uso, válido 10
   minutos.
3. Al abrirlo, entra directo y el dispositivo queda con la misma sesión de 30 días.

Ventajas: no hay nada que recordar ni que tipear, y el alta se resuelve solo. Costo:
depende de un canal de entrega real y de que el número esté verificado; si WhatsApp
falla, el vecino no puede entrar. El PIN funciona hoy sin esa dependencia, así que
conviene conservarlo como respaldo aunque se agregue el enlace. En ambos casos la
sesión, la revocación y el alcance por unidad no cambian.

## Probar pagos y expensas

1. Seleccionar Porres y abrir Conciliación → Importar extracto → Usar extracto
   de ejemplo. Incluye cuatro ingresos y un débito omitido como pago.
2. Imputar coincidencias verificadas: se asocian los dos pagadores conocidos.
3. Revisar los otros movimientos y asignarlos a 3003 y 3004 respectivamente.
4. Consultar las cuentas en Unidades, incluido el saldo de un pago parcial.
5. En Expensas, cerrar agosto 2026 (corte de ejemplo: 20/09/2026).
6. Cargar gastos de septiembre, p. ej. mantenimiento por $380.000, con rubro y,
   si corresponde, proveedor y comprobante.
7. Preparar liquidación con dos vencimientos futuros; revisar y aprobar.
8. Descargar los PDFs y abrir los enlaces del portal local.
9. Preparar correos genera una entrada por boleta en la bandeja de salida.
   AUTO_DISPATCH=false conserva la ejecución manual de cada envío.

Una boleta emitida conserva los valores de emisión. Los pagos posteriores se
reflejan en la cuenta corriente, sin modificar silenciosamente ese documento.

### Gastos y detalle en la boleta

Cada gasto lleva un rubro y, opcionalmente, proveedor y comprobante. En Expensas →
Gastos se puede **editar o eliminar** hasta emitir la liquidación de su período;
después queda bloqueado porque forma parte de boletas emitidas. Las correcciones y
eliminaciones quedan auditadas con los valores anteriores. Los gastos cargados antes
de esta versión figuran en "Otros gastos".

El PDF agrega una página con los gastos agrupados por rubro, el total del consorcio y
la participación de la unidad. El portal muestra lo mismo en **En qué se gastó**.
Concepto, proveedor y comprobante son visibles para todas las unidades del consorcio:
no cargar ahí datos personales. Las boletas emitidas antes de esta versión muestran el
detalle si había gastos cargados, pero no el porcentaje, que entonces no se guardaba.

La leyenda "Versión de prueba" se controla en Configuración → **Leyenda de las
boletas**. Está activa por defecto y se fija al emitir: cambiarla no altera las
boletas anteriores.

## Extracto bancario

CSV UTF-8; columnas id, fecha e importe obligatorias:

```csv
id;fecha;importe;pagador;identificador;alias;referencia
MOV-001;2026-09-08;100000,01;Lucía Gómez;PAGADOR-DEMO-01;;Expensas
```

- id: referencia bancaria estable y única dentro del consorcio, para deduplicar.
- fecha: acreditación YYYY-MM-DD.
- importe: pesos con hasta dos decimales; admite 100.000,01 o 100000.01.
- identificador: dato bancario del pagador previamente asociado a una unidad.
- alias: referencia de destino que realmente aparezca en el extracto. Solo se
  usa como coincidencia verificada cuando identifica exclusivamente esa unidad.

También se acepta CSV separado por comas, entrecomillando campos que contengan
comas. El archivo específico del banco debe adaptarse al esquema. No se usan
comprobantes enviados por vecinos como confirmación bancaria de acreditación.

Centavos e importe sin identidad suficiente son sugerencias para revisar.
Todavía falta comprobar qué identificador entrega el banco para los alias por
unidad informados por la administración. El nombre del pagador solo no prueba
una asociación nueva.

## Cobranza y recordatorios

En Conciliación, **Preparar recordatorios** arma un mensaje por unidad con saldo
registrado positivo, con período, saldo, vencimientos y alias. El mensaje queda en
Configuración → Bandeja de salida con el botón **Copiar mensaje**.

Un recordatorio no se repite para la misma unidad y período en el mismo día, y no
se genera para unidades sin saldo. No modifica la cuenta corriente ni los pagos:
solo informa lo que ya está registrado. En modo demo el envío figura como simulado;
con `WHATSAPP_TOKEN` y `INTEGRATIONS_MODE=live` puede ejecutarse o automatizarse con
`AUTO_DISPATCH`.

## Extractos por correo

Con `INTEGRATIONS_MODE=live`, **Importar extractos de Gmail** busca los correos de
`GMAIL_STATEMENT_QUERY` (por defecto `label:extractos newer_than:7d`), toma el CSV
del cuerpo y lo procesa con el mismo importador del panel: mismas deduplicaciones,
sugerencias por identificador y débitos omitidos.

```dotenv
GMAIL_STATEMENT_QUERY=label:extractos newer_than:7d
GMAIL_STATEMENT_BUILDING_ID=30
```

Sin `GMAIL_STATEMENT_BUILDING_ID` la importación falla en lugar de adivinar a qué
consorcio pertenece el extracto. Una planilla con una fila inválida se rechaza
completa y queda registrada para revisión; los correos procesados se recuerdan para
no repetirlos. Solo se lee texto CSV en el cuerpo: no se abren adjuntos PDF.

## Reglas contables de prueba

- Importes enteros en centavos y prorrateo por restos mayores.
- Centavos identificadores conservados en ambos vencimientos; diferencias
  registradas como ajuste explícito. No se inventa un importe a pagar cuando el
  crédito cubre el cargo.
- Recargo propuesto: porcentaje configurado sobre el saldo impago al primer
  vencimiento. Se recalcula en períodos abiertos al cargar pagos anteriores;
  no depende del orden en que se importen. Sin saldo impago no se registra recargo.
- La imputación automática omite los movimientos de un período cerrado e informa
  cuántos quedaron pendientes de revisión contable; el resto se imputa igual.
- El cierre exige superar el segundo vencimiento y resolver los ingresos
  pendientes anteriores al corte. Guarda un snapshot de saldos.
- No se imputan pagos retroactivamente a un cierre. **Acreditar como ajuste**
  registra el pago tardío con motivo y fecha actual; el cierre y sus recargos no
  cambian.
- **Descartar** aparta un ingreso que no corresponde a ninguna unidad, con motivo
  obligatorio. No toca la cuenta corriente, deja de bloquear cierres y
  liquidaciones, y puede corregirse imputándolo después.
- **Marcar revisado** cierra un aviso de pago del portal sin acreditarlo.
- La nueva emisión exige cerrar el período anterior, revisar pagos relevantes
  pendientes y que los porcentajes sumen 100%.

El contador debe validar recargos, imputaciones, ajustes y cortes antes de usar
datos reales. V1 usa una participación general por unidad; no incluye gastos
particulares, múltiples categorías de prorrateo ni contabilidad fiscal.

## Integraciones reales

Configurar secretos en `.env`, cambiar INTEGRATIONS_MODE=live y reiniciar.
Con AUTO_DISPATCH=false cada envío se ejecuta desde el panel, salvo los
servicios con automatización propia. Para habilitar solo Trello, configurar
TRELLO_MODE=live y TRELLO_AUTO_DISPATCH=true. El resto conserva el modo general.
AUTO_DISPATCH=true procesa todos los servicios: no activarlo con destinatarios
de ejemplo.

| Servicio | Variables | Implementado |
| --- | --- | --- |
| Trello | TRELLO_KEY, TRELLO_TOKEN, TRELLO_LIST_ID; TRELLO_LIST_IDS y TRELLO_PRIORITY_LABEL_IDS opcionales | Crear y actualizar tarjetas, moverlas por estado y etiquetar prioridad. |
| Gmail | GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, GMAIL_QUERY | Importar etiqueta por páginas, actualizar reclamos del mismo hilo/remitente, enviar PDFs. |
| Calendar | OAuth + GOOGLE_CALENDAR_ID | Freebusy y eventos con ID determinista. |
| WhatsApp Business | WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN | Webhook HMAC, recepción durable y mensajes individuales. |
| Grupo de empleados | Nombre en Configuración | Solicitud copiable, entrega manual. |
| Web existente | Pendiente | Se incluye un portal local; no publica en la web actual. |

El tablero **Consorcios** está preparado con Nuevos, Espera autorización,
En atención, Espera al cliente y Resueltos. Las etiquetas indican prioridad
normal, alta o crítica. Cada tarjeta identifica código REC, consorcio, unidad,
canal y responsable; conserva el relato y sus ampliaciones.

Los IDs de las cinco listas y las tres etiquetas se guardan en `.env` como
`TRELLO_LIST_IDS` y `TRELLO_PRIORITY_LABEL_IDS` (JSON), junto con
`TRELLO_BOARD_ID`. Al ejecutar un envío, la tarjeta se crea o actualiza en la
lista correspondiente al estado actual. Los cambios de prioridad conservan
otras etiquetas agregadas manualmente. La resolución de una autorización
también prepara la actualización de Trello.

La sincronización es **app → Trello**: mover una tarjeta directamente en Trello
todavía no cambia el estado en la app. Con `TRELLO_MODE=demo`, las columnas están listas pero no se publican reclamos
reales. Con `TRELLO_MODE=live` y `TRELLO_AUTO_DISPATCH=true`, los reclamos se
publican y actualizan automáticamente aunque el modo general siga en demo. Para preparar la
estructura en otro tablero, `node scripts/prepare-trello.mjs ID_TABLERO`
muestra el destino y `--apply` aplica los cambios y guarda el mapeo local.

Google requiere habilitar APIs y autorizar un cliente OAuth. V1 recibe un refresh
token configurado; no incluye un asistente de conexión en el navegador. Scopes
típicos: gmail.readonly, gmail.send, calendar.events y calendar.freebusy. La
verificación de Google para una aplicación pública es una etapa aparte.

WhatsApp recibe en `/webhooks/whatsapp`, que necesita un endpoint HTTPS externo
para que Meta lo alcance. El mensaje se guarda antes del ACK y se procesa luego.
Los fallos quedan visibles para revisión. Audios y otros adjuntos son manuales.
Fuera de la ventana de atención se necesita WHATSAPP_NOTIFICATION_TEMPLATE: una
plantilla aprobada con un parámetro de texto en el cuerpo. El proveedor requiere
consentimiento registrado además de la aprobación de la intervención.

Los envíos de resultado incierto no se repiten automáticamente: comprobar el
servicio externo antes de reintentar. No se verificaron servicios reales sin
credenciales; las pruebas de adaptadores usan mocks.

## Acceso y operación

| Rol | Permisos |
| --- | --- |
| Cliente identificado | Su cuenta, reclamos y citas. |
| Vecino con sesión de portal | Su unidad únicamente: cuenta, boletas, reclamos y aviso de pago. |
| Operaciones | Reclamos, agenda y solicitudes de autorización. |
| Contaduría | Pagos, gastos, cuentas y liquidaciones. |
| Administración | Aprobaciones, configuración y las operaciones anteriores. |

### Una cuenta por persona

Sin cuentas, el panel es un prototipo local: cualquiera en esta computadora elige el rol.
Para activar el ingreso por persona:

1. Configuración → Equipo autorizado → **Generar código** en una persona de
   administración → **Usarlo ahora**. Elegí tu usuario y una contraseña de 10
   caracteres o más.
2. Desde ese momento todos necesitan cuenta. Generá un código para cada persona y
   entregáselo por un canal seguro: vale 24 horas y sirve una sola vez.
3. Cada persona abre el panel, toca **Tengo un código** y elige su usuario y contraseña.

El servidor toma de la sesión quién hace cada acción, y así queda en el historial. La
sesión dura 12 horas. Cinco contraseñas incorrectas bloquean esa cuenta dos
minutos, y cada bloqueo siguiente dura el doble, hasta una hora.
La función limita lo que cada persona puede hacer, no lo que puede ver: todo el equipo ve
los datos de la oficina y puede exportar el respaldo.

- **Contraseña olvidada:** administración genera otro código. Al usarlo se cierran las
  sesiones anteriores de esa persona.
- **Alguien deja la oficina:** Editar → desmarcar **Activa**. Pierde el panel y WhatsApp
  al instante; si vuelve, necesita un código nuevo. También se anulan todos los códigos
  pendientes, por si se quedó con alguno: volvé a generar los que falten usar.
- **Nadie de administración puede entrar:** en la computadora del servidor,
  `npm run acceso` muestra las personas y `npm run acceso -- staff_1` genera un código.

El respaldo JSON no incluye cuentas ni contraseñas. En una instalación nueva hay que
volver a generar los códigos.

Con cuentas, `APP_ADMIN_TOKEN` deja de abrir el panel; solo protege una instalación que
todavía no las tiene y la superficie eve interna. El asistente del panel permite simular
a un cliente, y queda registrado quién lo hizo, pero no a otra persona de la oficina. En
WhatsApp real la identidad proviene del remitente validado. Quien posee un enlace de
boleta puede descargarla.

## Desarrollo

```sh
npm run check       # Sintaxis
npm run typecheck   # Canal y herramientas eve
npm test            # Dominio, persistencia y adaptadores con mocks
npm run build       # Compilar superficie eve interna
npm run verify      # HTTP y navegador, base temporal y sin envíos reales
```

GitHub ejecuta estos controles, salvo `build`, en cada PR y en cada cambio de
`main` (`.github/workflows/ci.yml`), sin claves ni servicios reales.

La prueba de navegador usa Playwright (dependencia de desarrollo) y, en Mac, el
Chrome instalado. Si no hay Chrome: `pnpm exec playwright install chromium`. Las
capturas y boletas de QA se guardan en test-results, fuera de Git.

El panel usa Node y SQLite. `npm run agent:dev` inicia una superficie eve interna
adicional con herramientas de consulta y bearer token. Requiere GEMINI_API_KEY,
APP_ADMIN_TOKEN y EVE_OPERATOR_ID. No expone shell, archivos ni pagos.

El estado se guarda en SQLite con una fila por entidad y se reensambla como
documento en memoria: alcanza para una oficina local, no para múltiples réplicas
ni gran volumen. Para publicarla con HTTPS y recuperar
respaldos, ver [PUBLICAR.md](PUBLICAR.md). Falta la revisión contable.
