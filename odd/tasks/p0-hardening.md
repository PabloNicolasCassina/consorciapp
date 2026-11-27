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
| T1 | S1 | inline | pendiente | — |
| T2 | S5 | inline | pendiente | — |
| T3 | S2 | inline | pendiente | — |
| T4 | S3 | inline | pendiente | — |
| T5 | S4, S6 | inline | pendiente | — |
| T6 | todas | inline + verificador independiente | pendiente | — |

## Log

L1 (2026-11-26, pedido original): «Revisa el proyecto, contame las funcionalidades, que conviene implementar aca basandote en otros ejemplos exitosos de este caso»

L2 (2026-11-26): «hagamos p0, necesitas mi git?»

L3 (evaluación): P0 propuesto por el orquestador y aceptado por el usuario: commit real, limpieza de bases, restore probado y migración mínima a tablas por entidad.

L4 (línea base observada): `npm run check` pasa. `npm test` da 30/31. Falla `tests/integrations.test.mjs:82` porque `updateClaim` usa `updatedAt` (ISO con milisegundos) como clave de deduplicación del outbox: dos actualizaciones dentro del mismo milisegundo producen la misma clave y la segunda se descarta. Es un bug de producto, no del test.

L5 (inventario de datos): la única base con datos es `data/consorcio.sqlite` (6 reclamos, 4 boletas, 4 asientos, 33 eventos, último 2026-10-18T22:50Z). Los otros `consorcio N.sqlite-wal/-shm` no tienen archivo principal: son huérfanos. El WAL canónico tiene 959 KB sin checkpoint, así que copiar solo el `.sqlite` perdería casi todo el estado.

L6 (decisión de migración): se implementan tablas por entidad manteniendo la forma de documento en la API, en lugar de normalizar con columnas tipadas y capa de repositorio. Motivo: elimina la reescritura del blob completo y el riesgo de un único registro corrupto, sin tocar `domain.mjs` ni el servidor. Costo aceptado: cada `mutate` sigue siendo O(n) sobre el documento. La normalización completa queda como trabajo posterior.
