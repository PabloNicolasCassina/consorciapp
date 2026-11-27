# P0 — Endurecer la base antes de features

Objetivo: capturar el trabajo en Git, ordenar el almacenamiento y probar la restauración antes de agregar funcionalidad.
Rama: `main` (captura inicial) y `chore/p0-hardening` (correcciones y migración). Delivery: work-unit commits, sin push ni PR.
Runner: `npm test` (node --test vía `scripts/run.mjs`, Node 24 del runtime de Codex).

## Specs

S1 (pedido): «Commit real de todo». Todo el árbol de trabajo actual (`src/`, `public/`, `docs/`, `scripts/`, `agent/`, `fixtures/`, configs) queda versionado en Git, sin `.env`, `data/`, `node_modules` ni `test-results`.

S2 (pedido): «limpieza de bases duplicadas». Los archivos `data/consorcio N.sqlite-wal/-shm` sin base asociada se archivan fuera de `data/`, se conserva `data/consorcio.sqlite` como única base canónica y se checkpoint-ea su WAL. No se borra ninguna base con datos.

S3 (pedido): «restore probado del backup». Existe un comando de restauración del JSON exportado por `/api/backup` que valida la forma del documento, respalda el estado actual antes de reemplazarlo y se prueba con un round-trip exportar → mutar → restaurar → comparar.

S4 (pedido): «migración mínima a tablas por entidad». El estado deja de ser un único documento JSON en una fila: cada colección se guarda por entidad, se migra automáticamente la base existente sin pérdida y la API pública (`read()`/`mutate()`) no cambia para el dominio.

S5 (supuesto, no pedido explícito): la línea base debe quedar verde (31/31) antes de migrar. Hoy falla 1 test por una colisión real de claves de outbox en el mismo milisegundo; se corrige porque sin verde no se puede distinguir una regresión de la migración.

S6 (supuesto): los datos existentes del usuario no se alteran. Toda operación destructiva se archiva, nunca se borra, y la migración verifica paridad profunda antes de dar por buena la base nueva.

## Tasks

| ID | Spec | Route | Status | Commit / evidencia |
| --- | --- | --- | --- | --- |
| T1 | S1 | inline | hecho | `c8ab4f2` captura de la app completa (46 archivos versionados, sin `.env` ni `data/`) |
| T2 | S5 | inline | hecho | `14f1b4d` revisión monótona en claves de outbox; test nuevo y el de Trello en verde |
| T3 | S2 | inline | hecho | `daaa224` checkpoint de WAL al cerrar; huérfanos en `data/archive/orphans/`; respaldo en `data/archive/2026-11-26-pre-p0/` |
| T4 | S3 | inline | hecho | `0155289` `scripts/restore.mjs` + 3 tests; CLI probado con exit 2 sin `--yes` y exit 0 restaurando |
| T5 | S4, S6 | inline | hecho | `0155289` tablas `entities`/`documents`/`meta`; migración real con paridad OK; 4 tests de store |
| T6 | todas | inline + `gentle-ai-verify` | hecho | veredicto independiente S1–S6 los seis cumplidos, sin blockers; check, typecheck, test 46/46, verify HTTP+navegador OK |

## Log

L1 (2026-11-26, pedido original): «Revisa el proyecto, contame las funcionalidades, que conviene implementar aca basandote en otros ejemplos exitosos de este caso»

L2 (2026-11-26): «hagamos p0, necesitas mi git?»

L3 (evaluación): P0 propuesto por el orquestador y aceptado por el usuario: commit real, limpieza de bases, restore probado y migración mínima a tablas por entidad.

L4 (línea base observada): `npm run check` pasa. `npm test` da 30/31. Falla `tests/integrations.test.mjs:82` porque `updateClaim` usa `updatedAt` (ISO con milisegundos) como clave de deduplicación del outbox: dos actualizaciones dentro del mismo milisegundo producen la misma clave y la segunda se descarta. Es un bug de producto, no del test.

L5 (inventario de datos): la única base con datos es `data/consorcio.sqlite` (6 reclamos, 4 boletas, 4 asientos, 33 eventos, último 2026-10-18T22:50Z). Los otros `consorcio N.sqlite-wal/-shm` no tienen archivo principal: son huérfanos. El WAL canónico tiene 959 KB sin checkpoint, así que copiar solo el `.sqlite` perdería casi todo el estado.

L6 (decisión de migración): se implementan tablas por entidad manteniendo la forma de documento en la API, en lugar de normalizar con columnas tipadas y capa de repositorio. Motivo: elimina la reescritura del blob completo y el riesgo de un único registro corrupto, sin tocar `domain.mjs` ni el servidor. Costo aceptado: cada `mutate` sigue siendo O(n) sobre el documento. La normalización completa queda como trabajo posterior.

L7 (ejecución): cada corrección se observó en rojo antes de arreglarse. La paridad de la migración se comprobó dos veces: sobre una copia y sobre la base real (6 reclamos, 4 boletas, 4 asientos, 33 eventos, 11 envíos, 2 mensajes, 4 sesiones idénticos). `npm run verify` pasó con base temporal: HTTP y navegador. La base real quedó migrada con `state_legacy` conservada y respaldo previo en `data/archive/2026-11-26-pre-p0/consorcio.sqlite.before-migration`.

L8 (nota para el verificador): este equipo tiene Node 20 en el PATH y el proyecto requiere Node 24 (`node:sqlite`). `scripts/run.mjs` usa el runtime de Codex si existe, o la ruta de `CONSORCIO_NODE`. No tocar `data/consorcio.sqlite`: es la base real del usuario; usar copias.

L9 (verificación independiente, `gentle-ai-verify`): S1 a S6 cumplidos, ningún blocker. Ejecutó `npm test` (40/40), `check`, `typecheck` y `verify` en una copia temporal, reprodujo la migración sobre el respaldo previo real con paridad profunda, confirmó que un restore rechazado deja la base byte a byte, que editar un reclamo no toca boletas ni libro mayor, y que el orden sobrevive al cierre. Comparó importación de pagos, cierre y liquidación contra `c8ab4f2` sin diferencias.

L10 (avisos del verificador y qué se hizo): corregido el parseo de `scripts/restore.mjs` (un `--db` sin valor usaba `--yes` como ruta y salía con código 0) y los errores ahora son una línea sin stack trace. `validateState` rechaza entradas que no son objetos, así un respaldo con `claims:[null]` ya no restaura. Documentado `--db`, el código 2 y la ubicación del snapshot. Se acepta como deuda la observación de que el orden de claves del JSON de `/api/state` ahora depende de qué colecciones tienen datos: los consumidores son por clave y los valores son idénticos. Los 4 probes del verificador quedaron como `tests/p0-probes.test.mjs`, más 2 agregados para el parseo y el mensaje de error.
