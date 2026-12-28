# Consorcio · Oficina conectada

Primera versión local: reclamos por WhatsApp/Gmail, autorizaciones para proveedores,
Trello, agenda, conciliación de pagos, cuentas corrientes y boletas PDF.

```sh
npm run dev
```

Abrir **http://localhost:3210**. En Mac también podés ejecutar `Iniciar.command`.

Para mostrar la aplicación con datos ficticios y sin servicios externos: `npm run demo`.

Para trabajar con datos propios, sin los ficticios: `npm run oficina` ([guía](docs/GUIA.md#empezar-con-la-oficina-vacía)).

OpenRouter se configura en `.env` con `AI_PROVIDER=openrouter` y
`OPENROUTER_API_KEY`. Usa DeepSeek V4.1 Flash por `open-inference/fp4`,
sin proveedores alternativos. Reiniciar tras cambiar la configuración.
Sin clave funciona un modo de prueba por reglas. Las integraciones externas permanecen
simuladas con `INTEGRATIONS_MODE=demo`.

Leé la [guía de uso y configuración](docs/GUIA.md) para el recorrido de prueba,
CSV bancario, reglas contables, credenciales y límites de esta versión.

El grupo de empleados tiene entrega manual. La web existente aún no está
integrada. Los datos incluidos son ficticios; no es un despliegue de producción.
