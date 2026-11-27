# P1.3 — PIN del vecino y sesión durable

Objetivo: que el vecino entre cuando quiera sin pedirle un código a la oficina cada vez, con una credencial revocable y una sesión de 30 días.
Rama: `p1-portal-pin`. Delivery: work-unit commits; push y PR los decide el usuario.
Runner: `npm test` (node --test vía `scripts/run.mjs`, Node 24).

## Specs

S1: El primer acceso usa el código de alta y, en ese mismo paso, el vecino define un PIN de 6 dígitos. El PIN se guarda con sal y derivación scrypt; no se puede leer.

S2: El acceso habitual es unidad + PIN. Cinco intentos fallidos bloquean dos minutos sin borrar el PIN. Un PIN predecible o de formato inválido se rechaza.

S3: La sesión dura 30 días y se renueva al usarse, con una escritura como máximo por día. Sigue siendo cookie `HttpOnly`, `SameSite=Strict`, token hasheado.

S4: La oficina ve si la unidad tiene PIN y su último acceso, y puede revocar todas las sesiones sin tocar el PIN.

S5: Un PIN olvidado se reemplaza con un código de alta nuevo. Un PIN inválido no consume el código.

S6 (supuesto): el PIN se elige en la misma pantalla del código, así que no depende de ningún envío externo.

S7 (supuesto): el link mágico queda documentado como alternativa cuando WhatsApp esté en live, sin implementar.

## Tasks

| ID | Spec | Route | Status | Commit / evidencia |
| --- | --- | --- | --- | --- |
| T1 | S1, S2, S5 | inline | hecho | `auth_credentials`, `checkPin`, `setPin`, `verifyPin` |
| T2 | S3 | inline | hecho | sesión 720 h con renovación deslizante |
| T3 | S1, S2, S5 | inline | hecho | login por PIN o por código + PIN nuevo |
| T4 | S4 | inline | hecho | `/api/portal/revoke` y `portalAccess` en el panel |
| T5 | todas | inline | hecho | 96 tests, `check`, `typecheck`, `verify` HTTP y navegador |
| T6 | S7 | inline | hecho | `docs/GUIA.md` § Alternativa documentada: link mágico |

## Log

L1 (2026-11-27): «hacelo con PIN para mostrar la demo pero documenta lo de link magico»

L2 (problema que motivó el cambio): el código de alta vence a los 15 minutos, no a las 12 horas, así que entregarlo un día y usarlo una semana después no funcionaba. Un código por acceso convierte a la oficina en mesa de ayuda.

L3 (decisión): la duración de la sesión no es el control de seguridad; lo son la credencial por unidad, la revocación y el límite de intentos. Se pasa a PIN propio + sesión de 30 días deslizante, y se conserva el código solo para alta y recuperación.

L4 (defecto encontrado al integrar): `/api/portal/revoke` entraba por la rama del vecino por el prefijo `/api/portal/`, quedaba sin la clave de administración y respondía 401 por falta de sesión de vecino. Se movió antes de esa rama y se excluyó de las rutas residentes, para que sea siempre una acción de oficina autenticada.

L5 (defecto evitado): el orden de validación importa. El PIN nuevo se valida **antes** de canjear el código, así un PIN inválido no quema el código de alta.
