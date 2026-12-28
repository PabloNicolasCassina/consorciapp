# Publicar con HTTPS

La app se publica en un servidor propio con Docker. Caddy recibe las visitas, consigue el
certificado y lo renueva solo; la app queda detrás y no se puede abrir directamente. No
sirve una plataforma sin disco permanente (como Vercel), porque la base es un archivo.

## Qué hace falta

- Un servidor Linux con Docker Compose 2, 1 GB de memoria libre y los puertos 80 y 443 abiertos.
- Un dominio o subdominio con un registro A que apunte al servidor. Sin registro AAAA,
  salvo que Docker tenga IPv6 configurado: si no, todas esas visitas parecen venir de la
  misma conexión y comparten el límite de intentos.

## Primera vez

En el servidor, con el repositorio descargado:

1. `cp .env.example .env` y `chmod 600 .env`. Completá `SITE_DOMAIN=oficina.tudominio.com` y
   dejá `APP_ADMIN_TOKEN` vacío. Los envíos reales siguen apagados hasta que los actives.
   Un valor que contenga `$` va entre comillas simples.
2. Creá la oficina vacía. Si salteás este paso, la base arranca con datos ficticios:

   ```sh
   docker compose build
   docker compose run --rm app node scripts/office.mjs --nombre "Nombre y apellido" --whatsapp 5493511234567
   ```

3. Levantá todo:

   ```sh
   docker compose up -d --build
   ```

4. Usá el código que mostró el paso 2 en `https://tu-dominio` → **Tengo un código**. Si
   venció o lo perdiste, generá otro:

   ```sh
   docker compose exec app node scripts/access.mjs staff_1
   ```

Hasta que exista esa cuenta, el panel publicado no acepta nada más que un código.

Para llevar la base que usás en tu computadora en lugar de una vacía, creá una copia ahí con `npm run respaldo`, subila al servidor y restaurala:

```sh
docker compose stop app
docker compose run --rm -T app sh -c 'cat > data/traida.sqlite && node scripts/backup.mjs --restaurar data/traida.sqlite --yes && rm data/traida.sqlite' < copia.sqlite
docker compose start app
```

No dejes las dos funcionando con envíos reales: cada una mandaría sus mensajes.

## Actualizar

```sh
docker compose exec app node scripts/backup.mjs
git pull
docker compose up -d --build
```

## Respaldos

La app guarda una copia completa por día, cuentas incluidas, y conserva las últimas 14. La
comprueba antes de darla por buena. Configuración muestra la fecha de la última y avisa si
falló o tiene más de dos días. En tu computadora funciona igual, en `data/backups`.
Las copias manuales (`npm run respaldo`) y las `pre-restore` no se borran solas.

**Esas copias están en el mismo disco que la base.** Si se pierde el servidor, se pierden
las dos. Programá una descarga a otro lugar; en el servidor las obtenés así:

```sh
docker compose cp app:/app/data/backups ./respaldos
```

Las copias tienen datos personales: guardalas en un lugar privado y cifrado.

### Restaurar

```sh
docker compose exec app node scripts/backup.mjs --lista
docker compose stop app
docker compose run --rm app node scripts/backup.mjs --restaurar /app/data/backups/ARCHIVO.sqlite --yes
docker compose start app
```

Sin `--yes` solo comprueba el archivo. La base reemplazada queda guardada como
`pre-restore-…`. Después de restaurar:

- Todos vuelven a ingresar, con la contraseña o el PIN que tenían en esa fecha.
- Los envíos y los mensajes de WhatsApp que estaban pendientes quedan para revisar, porque
  pudieron haberse enviado o respondido después.
- Si diste de baja a alguien después de esa copia, vuelve a figurar activo: dalo de baja otra vez.

En tu computadora: `npm run respaldo -- --lista` y `npm run respaldo -- --restaurar ARCHIVO --yes`,
con la app cerrada.

## Límite de intentos

- **Por cuenta o unidad:** cinco errores seguidos la bloquean 2 minutos; cada bloqueo dura
  el doble que el anterior, hasta una hora. Ingresar bien o usar un código nuevo lo reinicia.
- **Por conexión:** 20 errores en 15 minutos, sumando oficina, códigos y portal, frenan los
  ingresos desde ahí hasta que se cumpla el plazo. Quien ya ingresó con su cuenta sigue
  trabajando.
  Elegir un PIN nuevo inválido no suma, y repetir la misma clave compartida vieja suma una
  sola vez. Reiniciar la app borra este conteo, no los bloqueos por cuenta.
