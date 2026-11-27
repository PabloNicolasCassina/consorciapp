# P1 — Portal del vecino con identidad propia

Objetivo: que un vecino entre a su unidad con credenciales propias, vea su cuenta y sus reclamos, y pueda avisar un pago sin depender del envío externo de WhatsApp.
Rama: `p1-vecino`. Delivery: work-unit commits sobre la rama; push y PR quedan para el usuario.
Runner: `npm test` (node --test vía `scripts/run.mjs`, Node 24).

## Specs

S1: Un vecino entra con el código de su unidad y un código de acceso de un solo uso generado por la administración. El código vence, se invalida al usarse y al emitir uno nuevo.

S2: La sesión del vecino es independiente de la clave de administración: cookie `HttpOnly`, `SameSite=Strict`, token aleatorio guardado como hash en el servidor, vencimiento y cierre de sesión.

S3: El portal muestra solo su unidad: saldo, movimientos, boletas con su enlace de descarga y los reclamos de esa unidad.

S4: El vecino puede registrar un reclamo y avisar un pago. El aviso queda como pendiente de revisión y nunca acredita el pago.

S5: Ninguna ruta del portal permite leer ni modificar otra unidad ni ejecutar acciones de oficina.

S6 (supuesto): el código de acceso se entrega manualmente porque WhatsApp y Gmail siguen en modo demo. El portal no depende de un envío externo para funcionar.

S7 (supuesto): los códigos y sesiones viven en tablas propias y no dentro del documento de estado, para que nunca aparezcan en `/api/state` ni en un respaldo JSON.

## Tasks

| ID | Spec | Route | Status | Commit / evidencia |
| --- | --- | --- | --- | --- |
| T1 | S1, S2, S7 | inline | hecho | `src/auth.mjs`, tablas `auth_codes`/`auth_sessions`, 7 tests |
| T2 | S3, S4, S5 | inline | hecho | `src/portal.mjs`, `notifyPayment`, colección opcional `paymentNotices`, 6 tests |
| T3 | S1, S2, S5 | inline | hecho | rutas `/api/portal/*` y `/api/access-codes`; cookie separada |
| T4 | S3, S4 | inline | hecho | `public/portal.html`, `portal.js`, `portal.css` |
| T5 | S1, S4 | inline | hecho | botón de código en Cuenta corriente y avisos en Conciliación |
| T6 | todas | inline + `gentle-ai-verify` | hecho | veredicto independiente S1–S7 los siete cumplidos; 76 tests, check, typecheck y verify HTTP+navegador OK |

## Log

L1 (2026-11-27): «Vamos a p1»

L2 (alcance): P1 se parte en P1.1 identidad y portal del vecino (esta entrega) y P1.2 cobranza activa. El orden lo decide la evidencia: sin credenciales de WhatsApp ni Gmail, un canal de entrega automático sería simulado, mientras que la identidad y el portal funcionan hoy con entrega manual del código.

L3 (límite conocido): el portal no reemplaza la acreditación bancaria. Un aviso de pago es intención del vecino; la imputación sigue saliendo del extracto.

L4 (implementación): el portal reutiliza las reglas del dominio en lugar de duplicarlas: un reclamo del portal pasa por `createClaim` y hereda prioridad y solicitud de autorización cuando corresponde. `notifyPayment` es la única pieza nueva y por diseño no escribe en `ledger` ni en `payments`.

L5 (límites del código): se agregó la colección opcional `paymentNotices`. Los respaldos anteriores no la tienen y se normalizan a lista vacía, así un backup de P0 sigue restaurando.

L6 (defectos encontrados durante la integración): la ruta `/api/portal` sin barra final no coincidía con el prefijo permitido y caía en el guard de administración; y `/portal` entraba en el handler de boletas por token. Ambos se corrigieron antes de cerrar y quedaron cubiertos por `npm run verify`.

L7 (nota para el verificador): Node 24 obligatorio (`node:sqlite`). Este equipo tiene Node 20 en el PATH; usar `CONSORCIO_NODE` o el binario del runtime de Codex. No abrir `data/consorcio.sqlite` en escritura: es la base real.

L8 (verificación independiente): S1 a S7 cumplidos, sin blockers de datos ni de permisos. Reprodujo los mensajes exactos, el cookie endurecido, el aislamiento por sesión, la idempotencia del aviso, la compatibilidad de respaldos anteriores y que `auth_*` nunca viaja en el estado.

L9 (avisos del verificador y qué se hizo): F1 era una entrega falsa y se corrigió: el panel calculaba la lista de avisos pero no la renderizaba, así que ahora Conciliación muestra "Avisos de pago de vecinos" con su estado y `npm run verify` lo comprueba en el navegador. F2 y F3 se corrigieron juntos: los intentos fallidos ya no anulan el código, solo lo bloquean dos minutos, y el vecino legítimo lee "Demasiados intentos fallidos. Esperá dos minutos y volvé a intentar." en lugar de "ya fue usado". Un código nuevo desbloquea al instante.

L10 (pruebas sumadas): los 17 probes del verificador quedaron como `tests/portal-security.test.mjs` (12) y `tests/portal-http.test.mjs` (5), con las dos aserciones de bloqueo adaptadas a la conducta corregida. Total 76.
