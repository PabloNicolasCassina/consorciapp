# P1.2 — Cobranza activa y extractos por correo

Objetivo: que la oficina pueda reclamar saldos con un mensaje listo y traer extractos bancarios desde Gmail, sin inventar envíos ni acreditaciones.
Rama: `p1-cobranza`. Delivery: work-unit commits; push y PR los decide el usuario.
Runner: `npm test` (node --test vía `scripts/run.mjs`, Node 24).

## Specs

S1: La oficina prepara recordatorios de pago para las unidades con saldo registrado positivo de un consorcio. Cada recordatorio incluye unidad, período, saldo, vencimientos y alias de transferencia.

S2: Un recordatorio no se duplica para la misma unidad y período en el mismo día, y una unidad sin saldo no genera recordatorio.

S3: El recordatorio queda en la bandeja de salida con su texto copiable. Sin WhatsApp configurado el estado es simulado o bloqueado; nunca "enviado" sin confirmación del servicio.

S4: La importación de extractos desde Gmail toma los correos de una búsqueda configurable, extrae el CSV del cuerpo y usa el mismo importador del panel: mismas deduplicaciones, sugerencias y débitos omitidos.

S5: Un correo sin CSV válido, o una planilla con una fila inválida, no crea pagos y queda registrado para revisión. Sin `GMAIL_STATEMENT_BUILDING_ID` la importación falla en lugar de adivinar el consorcio.

S6 (supuesto): el correo del banco se configura en `.env` y la importación real exige `INTEGRATIONS_MODE=live`; en modo demo el panel informa el rechazo.

S7 (supuesto): ningún recordatorio modifica la cuenta corriente, los pagos ni el saldo. Solo el extracto acredita.

## Tasks

| ID | Spec | Route | Status | Commit / evidencia |
| --- | --- | --- | --- | --- |
| T1 | S1, S2, S7 | inline | hecho | `prepareReminders` en `src/domain.mjs`; clave `reminder:unidad:período:día` |
| T2 | S3 | inline | hecho | tipo `payment_reminder` en el outbox y en `dispatch` |
| T3 | S4, S5, S6 | inline | hecho | `pollStatements` + `extractStatementCsv` en `src/integrations.mjs` |
| T4 | S1, S3, S4 | inline | hecho | botones en Conciliación y copia desde la bandeja |
| T5 | todas | inline | hecho | 9 tests nuevos, 85 en total; `verify` HTTP y navegador |

## Log

L1 (2026-11-27): «Despues hace p1.2», sobre el plan aceptado de cobranza activa y conciliación desde Gmail.

L2 (orden real de trabajo): el código se escribió antes de este documento. Se deja registrado para no simular un proceso que no ocurrió; las specs se derivaron del plan acordado y de lo implementado, no al revés.

L3 (decisión sobre el canal): el recordatorio se encola con su texto y `dispatch` lo trata como cualquier envío. En demo queda `simulated`; con WhatsApp en live y `AUTO_DISPATCH`, sale solo. La oficina siempre puede copiar el mensaje.

L4 (decisión sobre Gmail): la importación exige consorcio configurado y `INTEGRATIONS_MODE=live`, reutiliza `importPayments` y corre en una transacción, así una planilla con una fila inválida no deja pagos a medio importar. Los correos procesados se recuerdan en `statementImports` para no repetirlos.

L5 (límite conocido): no se leen adjuntos PDF ni planillas binarias. Solo texto CSV en el cuerpo o en una parte de texto del correo.
