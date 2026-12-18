# Despliegue a producción (piloto con una clínica)

Arquitectura: **dos procesos** de la misma imagen (`Dockerfile`) y una base Postgres.

| Proceso | Comando | Instancias |
|---|---|---|
| Servidor web (API, webhook, SPA en `/app`) | `npm start` | 1 o más |
| Worker (crons, recordatorios, sync de calendario) | `npm run start:worker` | **exactamente 1** |

`render.yaml` describe todo para Render. En Railway o un VPS es lo mismo: dos servicios con esa imagen y distinto comando.

## 1. Repositorio en GitHub
1. Crear un repositorio **privado** vacío en GitHub.
2. `git init` ya está hecho. Revisar `git status`: **no debe aparecer `.env`** (está en `.gitignore`).
3. Primer commit y `git remote add origin ...` + `git push -u origin main`.
4. Si alguna vez un secreto llegó a un commit, rotarlo: borrarlo después no lo saca del historial.

### Antes del primer push: los `package-lock.json` apuntan al registro privado de la empresa
Los dos lockfiles (`package-lock.json` y `frontend/package-lock.json`) tienen las URLs de descarga en `tr1.jfrog.io`
(el registro interno), que un servidor público no puede alcanzar: `npm ci` falla (verificado con `docker build`). Hay que
reemplazar `https://tr1.jfrog.io/artifactory/api/npm/npm/` por `https://registry.npmjs.org/` en ambos (los hashes de
integridad no cambian) y volver a probar `docker build -t clinica-test .`. Además evita publicar la URL interna en GitHub.

## 2. Crear los servicios (Render)
1. New → Blueprint → elegir el repositorio. Lee `render.yaml` y crea base, web y worker.
2. Cargar los secretos marcados `sync: false` en **los dos** servicios (web y worker usan las mismas variables).
3. Elegir región cercana a la clínica y revisar el plan de la base: tiene que incluir **respaldos** y no pausarse por inactividad (los gratuitos suelen hacerlo).

## 3. Variables de entorno (valores propios de producción)
Generar con `openssl rand -hex 32`: `JWT_SECRET` y `CALENDAR_TOKEN_ENCRYPTION_KEY`. **No reutilizar los de desarrollo.**
Guardar `CALENDAR_TOKEN_ENCRYPTION_KEY` en un lugar seguro aparte: si se pierde, hay que volver a cargar el token de WhatsApp de cada clínica y reconectar los calendarios.

| Variable | Valor |
|---|---|
| `DATABASE_URL` | la de la base de Render (el blueprint la conecta) |
| `WHATSAPP_VERIFY_TOKEN` | un texto largo al azar; el mismo que se pone en Meta |
| `ANTHROPIC_API_KEY` | clave de producción |
| `PUBLIC_BASE_URL`, `FRONTEND_URL` | `https://tu-dominio` (sin barra final) |
| `SMTP_*` | un SMTP real (Mailhog es solo de desarrollo) |
| `TRUST_PROXY_HOPS` | ver abajo |
| `GOOGLE_PLACES_API_KEY` | opcional |
| `GOOGLE_SPEECH_CREDENTIALS` | opcional: el JSON de la cuenta de servicio de Google Cloud para transcribir las notas de voz (ver abajo) |

Las credenciales de OAuth de Google y de Microsoft **no** van al `.env`: se cargan en la app, en Catálogos → Secretos.

### Notas de voz: Google Cloud Speech-to-Text
Va en el **mismo proyecto de Google Cloud** que las demás APIs de Google de la plataforma (decidido el 2026-12-08: un solo proyecto para que el mantenimiento sea más simple). Es una API con credenciales del servidor, **sin OAuth y sin pasar por la verificación de la app de Google**.
1. En Google Cloud Console, en ese proyecto: habilitar **Cloud Speech-to-Text API** (con la facturación ya activa) y poner un **presupuesto con alertas** (el costo es por minuto de audio, no por mensaje).
2. IAM → Cuentas de servicio: crear una cuenta (por ejemplo `pontic-speech`) con el rol **Cloud Speech Client**. Descargar su clave JSON.
3. En Render, `GOOGLE_SPEECH_CREDENTIALS` = el JSON **en base64** (`base64 -w0 clave.json`), que no tiene saltos de línea. Si falta, se prueba con la cuenta de servicio de Calendar (`GOOGLE_CLIENT_EMAIL`/`GOOGLE_PRIVATE_KEY`) más `GOOGLE_CLOUD_PROJECT`. Opcionales: `GOOGLE_SPEECH_LOCATION` (default `global`), `GOOGLE_SPEECH_MODEL` (default `long`) y `GOOGLE_SPEECH_LANGUAGE` (default `es-MX`).
4. **No activar el registro de datos** del proyecto para Speech-to-Text: es lo que hace que Google no guarde el audio ni el texto.
5. Cargar en Costos → Tarifas `google_speech:transcripcion` en **USD por minuto** (verificar la tarifa vigente en la página de precios de Google antes) y dar la función `transcripcion_voz` al plan de la clínica (Plus la trae; para Base, agregarla desde Planes).
6. **Probarlo con un audio real** de WhatsApp en español de México antes de abrirlo a pacientes: formato (Opus), calidad con nombres y términos del rubro, y que el modelo y la región elegidos acepten es-MX.

### `TRUST_PROXY_HOPS`
Sin esto, la IP que ve el servidor es la del proxy: el límite de intentos de login cuenta a todos como una sola persona y la auditoría guarda una IP que no es la del usuario. Es la cantidad de proxies **entre el usuario y la app**: **En Render la cantidad real es 3** (verificado el 2026-11-25 con la URL `onrender.com`, sin dominio propio): con 1, Auditoría guardaba IPs `172.71.x.x` (de Cloudflare, que cambian en cada evento); con 2, una IP interna `10.x.x.x` de Render; con 3, la IP pública real. **Si se conecta un dominio propio con el proxy naranja de Cloudflare, puede cambiar** (un salto más): volver a comprobarlo. Mal puesto, `X-Forwarded-For` se puede falsificar. Después de desplegar, entrar al panel y comprobar en Auditoría que la IP guardada es la tuya.

## 4. Base de datos
Las migraciones corren solas antes de cada despliegue (`preDeployCommand: npx prisma migrate deploy`). La primera vez, además, **una sola vez** y desde una consola del servicio web:

```
npm run db:seed        # roles, permisos, planes, países, títulos, seguros
```

Después crear el primer super-admin (`prisma/seed.ts` / script correspondiente) y la clínica desde el panel ("Crear clínica").
Hay migraciones que tocan datos (ver "Todavía no hay ambientes…" en CLAUDE.md): en una base vacía no importan.

## 5. Dominio (Cloudflare como DNS)
1. En Render, agregar el dominio propio al servicio web; muestra un `CNAME`.
2. En Cloudflare → DNS, crear ese `CNAME`. Empezar con el proxy **desactivado** (nube gris) hasta que el certificado esté emitido; después se puede activar (y volver a comprobar `TRUST_PROXY_HOPS`: hoy vale 3 con la URL de Render).
3. Comprobar `https://tu-dominio/health` → `ok`.

## 6. Meta (WhatsApp)
1. Webhook: `https://tu-dominio/webhook`, con el `WHATSAPP_VERIFY_TOKEN` de producción. Suscribir el campo `messages`.
2. Token **permanente** de un usuario del sistema (Meta Business → Usuarios del sistema), no el temporal de 24 h. Cargarlo en la clínica desde el panel.
3. Crear las plantillas en el WABA de la clínica (`POST /platform/clinics/:id/whatsapp/templates`) y esperar la aprobación. Ver cuáles quedaron `REJECTED`.
4. El número real de la clínica tiene que estar fuera del modo de pruebas (sin la lista de números permitidos).

## 7. Google Calendar
Publicar la app de Google (de "Prueba" a "En producción") y registrar `https://tu-dominio/oauth/google/callback` como URI de redirección. Detalle en CLAUDE.md, "El OAuth de Google está probado solo en local".

## 8. Verificación posterior
- `/health` responde; el login funciona; la IP de Auditoría es la real.
- **El worker está corriendo**: Monitoreo → worker "vivo". Si no corre, no salen recordatorios y nadie avisa.
- Mandar un WhatsApp de prueba y ver la respuesta; revisar Monitoreo → Solicitudes al asistente.
- Probar un respaldo: saber cómo se restaura la base *antes* de necesitarlo.
- Cargar las tarifas en Costos → Tarifas.

---

# Lista de verificación previa al piloto con datos reales

Marcar cada punto antes de conectar el número de la clínica. Los puntos 1 y 2 son bloqueantes.

## 1. Privacidad y legalidad (bloqueante)
- [ ] Confirmar con alguien con criterio legal qué exige la ley de protección de datos del país de la clínica (datos de salud).
- [ ] Política de privacidad y términos de servicio revisados por un abogado y publicados (borradores en `docs/legal/`).
- [ ] Acuerdo escrito con la clínica: qué datos se tratan, quién es responsable, qué pasa al terminar el piloto.
- [ ] Aviso de privacidad / consentimiento para los pacientes: sus mensajes pasan por Meta (WhatsApp) y por la API de Anthropic, y el asistente lee observaciones e historial de la ficha.
- [ ] Revisar las condiciones de retención de datos de la cuenta de Anthropic y de Meta.
- [ ] El personal de la clínica sabe que lo escrito en observaciones y comentarios lo lee un modelo (la pantalla ya lo avisa).

## 2. Respaldos y recuperación (bloqueante)
- [ ] Postgres de pago con respaldos automáticos (no el gratuito, que tiene límite de vida).
- [ ] **Restauración de prueba hecha** en una base aparte, antes del primer paciente.
- [ ] `CALENDAR_TOKEN_ENCRYPTION_KEY` guardada fuera de la base y fuera de GitHub (si se pierde, hay que recargar los tokens y reconectar los calendarios).
- [ ] Ningún secreto en el repositorio (`git status` limpio de `.env`; ver sección 1 de esta guía).

## 3. Monitoreo
- [ ] Monitor externo (UptimeRobot o similar) sobre `https://tu-dominio/health`, con aviso por mail.
- [ ] Monitoreo de la app: el worker figura "vivo".
- [ ] Revisar Monitoreo todos los días las primeras semanas: errores, cola de mensajes, derivaciones sin avisar.
- [ ] Los recordatorios llevan marca de "ya enviado" (no se duplican si el cron corre dos veces). Las citas que ya existían al desplegar no la tienen: la primera pasada puede repetir un aviso una sola vez.

## 4. Entorno de pruebas
- [ ] Segundo conjunto de servicios (otro nombre, otra base con datos de prueba) para probar cambios antes de producción.
- [ ] Nunca probar con el número ni los pacientes reales; el Chat de pruebas no manda nada a WhatsApp.

## 5. Qué dejar apagado al inicio
- [ ] La clínica del piloto en el plan **Base**: el contacto por próxima cita y el seguimiento de campañas son del plan Plus (y además tienen su interruptor, apagado hasta que Meta apruebe `proximo_control` y `seguimiento_campana`). Subir a Plus recién cuando estén aprobadas.
- [ ] `nextVisitOutreachEnabled` apagado hasta tener `proximo_control` aprobada en Meta.
- [ ] `campaignFollowUpEnabled` apagado hasta tener `seguimiento_campana` aprobada.
- [ ] Empezar solo con agendar, cancelar, reprogramar y recordatorios.
- [ ] Revisar conversaciones reales los primeros días (casos AU-20 y similares de `docs/casos-de-uso-y-pruebas.md`).

## 6. Configuración de la clínica
- [ ] Horario de atención cargado (sin horario no se agenda), feriados confirmados.
- [ ] Servicios, profesionales (con servicios asignados), espacios y equipos cargados; servicio de primera vez marcado.
- [ ] Destinatario de urgencias cargado (mail de guardia) y `adminPhone` para avisos de configuración.
- [ ] Calendarios conectados y un bloqueo de prueba importado.
- [ ] Plantillas de WhatsApp creadas en el WABA de la clínica y **aprobadas** (ninguna en `REJECTED` o reclasificada a Marketing).
- [ ] Token permanente de WhatsApp (usuario del sistema), número fuera del modo de pruebas.
- [ ] Usuarios de la clínica creados con el rol mínimo que necesitan.

## 7. Pacientes existentes
- [ ] Excel de la clínica (nombre, teléfono con código de país, fecha de la última visita) recibido y revisado.
- [ ] Simulación hecha (`scripts/import-patients.ts` sin `--apply`) y avisos revisados con la clínica.
- [ ] Respaldo de la base y restauración de prueba hechos **antes** de cargar (ver `docs/migracion-clinica.md`).
- [ ] Instantánea de la agenda de Google tomada (`scripts/calendar-snapshot.ts`) antes de la primera cita.
- [ ] Conocido el procedimiento de rollback (tabla en `docs/migracion-clinica.md`).

## 8. Seguridad
- [ ] `TRUST_PROXY_HOPS` correcto: la IP en Auditoría es la real.
- [ ] Contraseña del super-admin larga y única; sin usuarios de prueba en producción.
- [ ] `JWT_SECRET` y claves propias de producción (no las de desarrollo).
- [ ] Decidido el plazo de retención de la auditoría (hoy no se borra nunca).

## Limpiar los pacientes de prueba de una clínica (antes de las pruebas productivas)

Borra **todos** los pacientes de una clínica con sus citas, conversaciones, comentarios, paquetes y esperas. Es **irreversible**: respaldo antes (`scripts/db-backup.sh`).

1. Abre la **shell del servicio web** en Render (necesita la base y las claves de Google, porque cancela las citas futuras y retira sus eventos del calendario).
2. **Simulación** (no escribe nada, solo cuenta):
   `npx tsx scripts/cleanup-clinic-patients.ts --clinic "RL ORTHODONTICS"`
3. Si los números son los esperados, borrar de verdad:
   `npx tsx scripts/cleanup-clinic-patients.ts --clinic "RL ORTHODONTICS" --apply --confirm "RL ORTHODONTICS"`
   (el nombre de `--confirm` tiene que ser **idéntico** al de la clínica; si no, se niega a borrar).
4. Al terminar dice cuántas citas se cancelaron y cuántos eventos del calendario se borraron. Si avisa de errores de calendario, esos eventos hay que quitarlos a mano.

Lo que **no** se limpia desde acá: invitaciones y eventos de calendario de citas que ya no existían antes (por ejemplo, de un borrado directo en la base); esos se borran a mano del calendario del profesional.

## Limpieza de TODOS los pacientes y citas de producción (migración `wipe_all_patients`)

La migración `20261210050000_wipe_all_patients` **borra todos los pacientes y citas de todas las clínicas** (con sus conversaciones, comentarios, paquetes, derivaciones, contactos de campaña y lista de espera) en la base donde se aplique. Se aplica sola con `prisma migrate deploy`, una única vez.

**Antes de desplegar:**
1. **Respaldo** (`scripts/db-backup.sh`). Es **irreversible**.
2. Que el **worker esté corriendo** en Render: es quien limpia los calendarios después.
3. **No la apliques en una base que no quieras vaciar** (desarrollo de otro equipo, una base restaurada, un staging con datos): se aplica en cualquier base donde corra `migrate deploy`. En desarrollo local, ya está marcada como aplicada (`prisma migrate resolve --applied`) para no borrar los datos de prueba.

**Qué hace y qué no:**
- Borra los datos de pacientes. **No toca** clínicas, profesionales, espacios, servicios, horarios, usuarios, campañas ni catálogos, ni los costos, las solicitudes al modelo ni Monitoreo. Deja una fila `clinic.patients_cleanup` en Auditoría por clínica (solo cantidades).
- **No puede avisarle a Google.** Por eso, antes de borrar deja en la tabla `PendingCalendarCleanup` lo que hay que limpiar de los calendarios (sin nombres ni teléfonos), y el **worker** (job `calendar-orphan-cleanup`, cada 10 minutos) borra el evento espejo de cada cita y manda la **cancelación de la invitación** (mismo UID) de las citas futuras al correo del profesional. Reintenta si Google o el correo fallan; si se agotan los intentos queda un evento en Monitoreo con lo que hay que quitar a mano.

**Después de desplegar:**
- Revisa Pacientes y Agenda (vacíos) y Auditoría (`clinic.patients_cleanup`).
- A los ~10 minutos, el calendario del profesional debe quedar sin las citas viejas y le llegan los correos de cancelación. Si algo falla, mira Monitoreo.
- Las invitaciones de citas que ya no existían **antes** de esta migración (de borrados anteriores) no están en la cola: se borran a mano del calendario.


## Stripe: cobro de la membresía de las clínicas

El código está listo (`services/billing-providers/stripe.ts`); falta la cuenta y configurarla. **Empezar siempre en modo de PRUEBAS** (claves `sk_test_…`) y recorrer todo el flujo antes de pasar a producción.

1. **Cuenta de Stripe México** (persona física con actividad empresarial, firma electrónica del SAT; el nombre legal tiene que coincidir con el RFC).
2. **Variables en Render, en el servicio WEB** (el worker no las necesita para los webhooks, pero sí `STRIPE_SECRET_KEY` si algún día cobra desde un job):
   - `STRIPE_SECRET_KEY` — la clave secreta (`sk_test_…` / `sk_live_…`). **Nunca va al repositorio ni a un chat.**
   - `STRIPE_WEBHOOK_SECRET` — el secreto del webhook del paso 3 (`whsec_…`).
   - `STRIPE_PORTAL_LOGIN_URL` — (opcional) el enlace de acceso al portal de clientes; va en el correo de «su tarjeta vence pronto».
3. **Webhook** (Stripe → Desarrolladores → Webhooks → Agregar endpoint): dirección `https://<dominio>/billing/webhook/stripe` y estos eventos, **solo estos**: `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.deleted`, y los cinco que mantienen al día la tarjeta y avisan de lo anormal: `customer.subscription.updated`, `payment_method.automatically_updated`, `invoice.payment_action_required`, `charge.refunded` y `charge.dispute.created` (en total NUEVE; el destino de Stripe se edita con «Edita el destino» → eventos). Copiar el «signing secret» a `STRIPE_WEBHOOK_SECRET`. Un evento con firma inválida responde 400; uno que no usamos, 200.
4. **Reintentos de cobro** (Stripe → Configuración → Facturación → Suscripciones y correos → «Reintentos» / recuperación de ingresos): que reintente **durante ~1 semana** (idealmente a los días 3, 5 y 7) y que, **al agotarse, NO cancele la suscripción** (dejarla «impaga» o «vencida»): el plazo de 14 días antes de inactivar lo manda Pontic (`billing-rules.ts`), y una suscripción cancelada no se vuelve a cobrar sola al regularizar.
5. **Portal de clientes** (Configuración → Facturación → Portal de clientes): permitir actualizar el método de pago y ver facturas. **No** permitir cancelar la suscripción desde el portal si la clínica no debe poder darse de baja sola (decisión de negocio). Activar y copiar el enlace de acceso a `STRIPE_PORTAL_LOGIN_URL`.
6. **Correos de Stripe** (Configuración → Correos de clientes): activar los avisos de cobro fallido y de tarjeta por vencer; se suman a los que manda Pontic.
7. **Actualización automática de tarjetas** (Stripe la ofrece por defecto en muchas cuentas; **confirmar con Stripe México que está activa para tu cuenta**).
8. **Probar de punta a punta en modo de pruebas** con las tarjetas de prueba de Stripe: detalle de una clínica con precio → «Generar enlace de pago» → pagar con `4242 4242 4242 4242` → la clínica queda «Al corriente» con la tarjeta; luego con `4000 0000 0000 0341` (falla al cobrar) para ver el ciclo de fallos. En local: `stripe listen --forward-to localhost:3000/billing/webhook/stripe` (Stripe CLI) da un `whsec_` temporal.
9. **Pasar a producción:** repetir los pasos 2 a 5 con las claves y el webhook de producción.
