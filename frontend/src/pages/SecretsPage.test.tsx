// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { SecretsPage } from "./SecretsPage";
import { renderPantalla, usuario } from "../test/render";

function secreto(over: Record<string, unknown> = {}) {
  return {
    key: "microsoft_client_secret",
    label: "Secreto de la app de Microsoft",
    description: "Lo usa cada clínica para conectar su Outlook.",
    impact: "Ninguna clínica puede conectar ni refrescar su Outlook.",
    renewal: ["Entra en Entra ID", "Crea un secreto nuevo", "Pégalo acá"],
    envVar: "MICROSOFT_CLIENT_SECRET",
    valorGuardado: false,
    origen: "env",
    expiresOn: "2031-01-15",
    note: null,
    daysLeft: 400,
    state: "ok",
    resumen: "vence en 400 días",
    lastReminderOn: null,
    ...over,
  };
}

function respuesta(secretos: unknown[] = [secreto()]) {
  return { hoy: "2030-06-17", diasDeAviso: 7, secretos };
}

const GOOGLE = {
  guardado: { clientId: "123-abc.apps.googleusercontent.com", redirectUri: "https://app.test/oauth/google/callback" },
  origen: "base",
  respaldoEnEnv: true,
  redirectUriSugerida: "https://app.test/oauth/google/callback",
};

const edita = usuario({ clinicId: null, permissions: ["secretos.ver", "secretos.editar"] });
const soloVer = usuario({ clinicId: null, permissions: ["secretos.ver"] });

function rutas(secretos: unknown[] = [secreto()], google: unknown = GOOGLE, extra: Record<string, unknown> = {}) {
  return { "GET /platform/secrets": respuesta(secretos), "GET /platform/google-oauth": google, ...extra } as never;
}

describe("Secretos de las integraciones", () => {
  describe("vencimiento", () => {
    it("muestra de dónde sale el valor en uso, qué pasa si vence y cómo se renueva", async () => {
      renderPantalla(<SecretsPage />, { sesion: soloVer, rutas: rutas() });
      expect(await screen.findByText("Secreto de la app de Microsoft")).toBeInTheDocument();
      expect(screen.getByText("Vigente · vence en 400 días")).toBeInTheDocument();
      expect(screen.getByText(/Tomado de MICROSOFT_CLIENT_SECRET en el .env/)).toBeInTheDocument();
      expect(screen.getByText(/Ninguna clínica puede conectar ni refrescar su Outlook/)).toBeInTheDocument();
      expect(screen.getByText("Crea un secreto nuevo")).toBeInTheDocument();
      expect(screen.getByText(/te avisamos por mail todos los\s+días desde 7 días antes/)).toBeInTheDocument();
    });

    it("sin fecha registrada lo advierte: sin ella no hay aviso posible", async () => {
      renderPantalla(<SecretsPage />, { sesion: soloVer, rutas: rutas([secreto({ expiresOn: null, state: null, resumen: null })]) });
      expect(await screen.findByText("Sin registrar")).toBeInTheDocument();
      expect(screen.getByText(/Todavía no hay una fecha registrada/)).toBeInTheDocument();
    });

    it("vencido y por vencer se marcan; el vencido dice desde cuándo", async () => {
      renderPantalla(<SecretsPage />, {
        sesion: soloVer,
        rutas: rutas([
          secreto({ key: "a", label: "Vencido", state: "vencido", expiresOn: "2030-06-01", resumen: "venció hace 16 días" }),
          secreto({ key: "b", label: "Por vencer", state: "por_vencer", resumen: "vence en 3 días" }),
        ]),
      });
      expect(await screen.findByText("Vencido · venció hace 16 días")).toBeInTheDocument();
      expect(screen.getByText(/Venció el 01\/06\/2030/)).toBeInTheDocument();
      expect(screen.getByText("Por vencer · vence en 3 días")).toBeInTheDocument();
    });

    it("sin ningún valor avisa que la integración no funciona", async () => {
      renderPantalla(<SecretsPage />, { sesion: soloVer, rutas: rutas([secreto({ origen: "ninguno" })]) });
      expect(await screen.findByText(/sin secreto la integración no funciona/)).toBeInTheDocument();
    });

    it("muestra cuándo salió el último aviso", async () => {
      renderPantalla(<SecretsPage />, { sesion: soloVer, rutas: rutas([secreto({ lastReminderOn: "2030-06-10" })]) });
      expect(await screen.findByText("Último aviso enviado: 10/06/2030")).toBeInTheDocument();
    });

    it("si la API falla muestra el error y permite reintentar", async () => {
      let intento = 0;
      const { user } = renderPantalla(<SecretsPage />, {
        sesion: soloVer,
        rutas: rutas([], GOOGLE, { "GET /platform/secrets": () => (++intento === 1 ? { status: 500, body: { error: "Base caída" } } : respuesta()) }),
      });
      expect(await screen.findByText("Base caída")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: /reintentar/i }));
      expect(await screen.findByText("Secreto de la app de Microsoft")).toBeInTheDocument();
    });

    it("quien solo puede ver no tiene ningún campo ni botón de edición", async () => {
      renderPantalla(<SecretsPage />, { sesion: soloVer, rutas: rutas([secreto({ valorGuardado: true })]) });
      await screen.findByText("Secreto de la app de Microsoft");
      expect(screen.queryByLabelText("Vence el")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Guardar" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Quitar el secreto guardado" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Dejar de seguir" })).not.toBeInTheDocument();
    });

    describe("guardar", () => {
      it("«Guardar» espera a que haya un cambio y una fecha completa", async () => {
        const { user } = renderPantalla(<SecretsPage />, { sesion: edita, rutas: rutas([secreto({ expiresOn: null, state: null })]) });
        const guardar = await screen.findAllByRole("button", { name: "Guardar" });
        expect(guardar.at(-1)).toBeDisabled();
        await user.type(screen.getByLabelText("Nota (opcional)"), "hola");
        expect(guardar.at(-1)).toBeDisabled(); // falta la fecha
        await user.type(screen.getByLabelText("Vence el"), "15/01/2032");
        expect(guardar.at(-1)).toBeEnabled();
      });

      it("solo la fecha: no manda el valor del secreto", async () => {
        const { api, user } = renderPantalla(<SecretsPage />, {
          sesion: edita,
          rutas: rutas([secreto()], GOOGLE, { "PUT /platform/secrets/microsoft_client_secret": {} }),
        });
        const campo = await screen.findByLabelText("Vence el");
        await user.clear(campo);
        await user.type(campo, "20/02/2032");
        await user.click((await screen.findAllByRole("button", { name: "Guardar" })).at(-1)!);
        expect(await screen.findByText(/Vencimiento guardado/)).toBeInTheDocument();
        expect(api.de("PUT /platform/secrets/microsoft_client_secret")[0].cuerpo).toEqual({ expiresOn: "2032-02-20", note: null });
      });

      it("con un secreto nuevo lo manda, avisa que ya se usa y vacía el campo (es de solo escritura)", async () => {
        const { api, user } = renderPantalla(<SecretsPage />, {
          sesion: edita,
          rutas: rutas([secreto()], GOOGLE, { "PUT /platform/secrets/microsoft_client_secret": {} }),
        });
        const valor = await screen.findByLabelText("Guardar el secreto aquí (opcional)");
        expect(valor).toHaveAttribute("type", "password");
        await user.type(valor, "valor-super-secreto");
        await user.type(screen.getByLabelText("Nota (opcional)"), " creado por Carlos ");
        await user.click((await screen.findAllByRole("button", { name: "Guardar" })).at(-1)!);
        expect(await screen.findByText(/Secreto guardado y verificado/)).toBeInTheDocument();
        expect(api.de("PUT /platform/secrets/microsoft_client_secret")[0].cuerpo).toEqual({
          expiresOn: "2031-01-15",
          note: "creado por Carlos",
          value: "valor-super-secreto",
        });
        expect(screen.getByLabelText("Guardar el secreto aquí (opcional)")).toHaveValue("");
        // Nunca se vuelve a mostrar en la pantalla.
        expect(screen.queryByText("valor-super-secreto")).not.toBeInTheDocument();
      });

      it("si el proveedor lo rechaza (secreto mal pegado) muestra el motivo", async () => {
        const { user } = renderPantalla(<SecretsPage />, {
          sesion: edita,
          rutas: rutas([secreto()], GOOGLE, { "PUT /platform/secrets/microsoft_client_secret": { status: 400, body: { error: "Microsoft no acepta ese secreto" } } }),
        });
        await user.type(await screen.findByLabelText("Guardar el secreto aquí (opcional)"), "mal");
        await user.click((await screen.findAllByRole("button", { name: "Guardar" })).at(-1)!);
        expect(await screen.findByText("Microsoft no acepta ese secreto")).toBeInTheDocument();
      });
    });

    describe("quitar", () => {
      it("«Quitar el secreto guardado» solo existe si hay uno, pide confirmación y borra solo el valor", async () => {
        const { api, user } = renderPantalla(<SecretsPage />, {
          sesion: edita,
          rutas: rutas([secreto({ valorGuardado: true, origen: "base" })], GOOGLE, { "DELETE /platform/secrets/microsoft_client_secret/value": { status: 204 } }),
        });
        await user.click(await screen.findByRole("button", { name: "Quitar el secreto guardado" }));
        expect(await screen.findByText("¿Quitar el secreto guardado?")).toBeInTheDocument();
        expect(api.llamadas.filter((l) => l.metodo === "DELETE")).toHaveLength(0);
        await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Quitar" }));
        expect(await screen.findByText(/Se usa MICROSOFT_CLIENT_SECRET del .env/)).toBeInTheDocument();
        expect(api.de("DELETE /platform/secrets/microsoft_client_secret/value")).toHaveLength(1);
      });

      it("sin valor guardado no se ofrece quitarlo", async () => {
        renderPantalla(<SecretsPage />, { sesion: edita, rutas: rutas() });
        await screen.findByText("Secreto de la app de Microsoft");
        expect(screen.queryByRole("button", { name: "Quitar el secreto guardado" })).not.toBeInTheDocument();
      });

      it("«Dejar de seguir» borra la fecha (no el secreto) tras confirmar", async () => {
        const { api, user } = renderPantalla(<SecretsPage />, {
          sesion: edita,
          rutas: rutas([secreto()], GOOGLE, { "DELETE /platform/secrets/microsoft_client_secret": { status: 204 } }),
        });
        await user.click(await screen.findByRole("button", { name: "Dejar de seguir" }));
        expect(await screen.findByText("¿Dejar de seguir este vencimiento?")).toBeInTheDocument();
        await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Dejar de seguir" }));
        expect(await screen.findByText(/Ya no se mandan avisos/)).toBeInTheDocument();
        expect(api.de("DELETE /platform/secrets/microsoft_client_secret")).toHaveLength(1);
        expect(api.de("DELETE /platform/secrets/microsoft_client_secret/value")).toHaveLength(0);
      });

      it("sin fecha registrada no hay nada que dejar de seguir", async () => {
        renderPantalla(<SecretsPage />, { sesion: edita, rutas: rutas([secreto({ expiresOn: null, state: null })]) });
        await screen.findByText("Secreto de la app de Microsoft");
        expect(screen.queryByRole("button", { name: "Dejar de seguir" })).not.toBeInTheDocument();
      });
    });
  });

  describe("Google Calendar (OAuth)", () => {
    it("muestra que está configurado y de dónde sale", async () => {
      renderPantalla(<SecretsPage />, { sesion: soloVer, rutas: rutas() });
      expect(await screen.findByText("Google Calendar (OAuth)")).toBeInTheDocument();
      expect(screen.getByText("Configurado")).toBeInTheDocument();
      expect(screen.getByText(/Guardado en la plataforma \(secreto cifrado\)/)).toBeInTheDocument();
    });

    it("sin configurar lo dice con fuerza y no ofrece verificar", async () => {
      renderPantalla(<SecretsPage />, { sesion: soloVer, rutas: rutas([secreto()], { ...GOOGLE, guardado: null, origen: "ninguno" }) });
      // La insignia y la línea «Valor en uso».
      expect(await screen.findAllByText("Sin configurar")).toHaveLength(2);
      expect(screen.getByText(/ninguna clínica puede conectar su calendario de Google/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Verificar ahora" })).not.toBeInTheDocument();
    });

    it("«Verificar ahora» dice si Google lo acepta o lo rechaza", async () => {
      let valido = true;
      const { user } = renderPantalla(<SecretsPage />, {
        sesion: soloVer,
        rutas: rutas([secreto()], GOOGLE, { "POST /platform/google-oauth/verify": () => ({ estado: valido ? "valido" : "invalido", verificadoEn: "2030-06-17T15:30:00.000Z" }) }),
      });
      await user.click(await screen.findByRole("button", { name: "Verificar ahora" }));
      expect(await screen.findByText(/Google lo acepta · verificado a las/)).toBeInTheDocument();
      valido = false;
      await user.click(screen.getByRole("button", { name: "Verificar ahora" }));
      expect(await screen.findByText("Google lo rechaza: reemplaza el secreto")).toBeInTheDocument();
    });

    it("una falla de red al verificar NO lo marca como inválido", async () => {
      const { user } = renderPantalla(<SecretsPage />, {
        sesion: soloVer,
        rutas: rutas([secreto()], GOOGLE, { "POST /platform/google-oauth/verify": { status: 502, body: { error: "No se pudo contactar a Google" } } }),
      });
      await user.click(await screen.findByRole("button", { name: "Verificar ahora" }));
      expect(await screen.findByText("No se pudo contactar a Google")).toBeInTheDocument();
      expect(screen.queryByText(/Google lo rechaza/)).not.toBeInTheDocument();
    });

    it("la primera vez hace falta el secreto; después se puede corregir lo demás sin repegarlo", async () => {
      const a = renderPantalla(<SecretsPage />, { sesion: edita, rutas: rutas([secreto()], { ...GOOGLE, guardado: null, origen: "ninguno" }) });
      const id = await screen.findByLabelText("ID de cliente");
      await a.user.type(id, "nuevo-id");
      const guardarNuevo = screen.getAllByRole("button", { name: "Guardar" })[0];
      expect(guardarNuevo).toBeDisabled(); // falta el secreto
      await a.user.type(screen.getByLabelText("Secreto del cliente"), "GOCSPX-x");
      expect(guardarNuevo).toBeEnabled();
      a.unmount();

      const b = renderPantalla(<SecretsPage />, { sesion: edita, rutas: rutas() });
      const redirect = await screen.findByLabelText("URI de redirección autorizada");
      await b.user.type(redirect, "/otra");
      expect(screen.getAllByRole("button", { name: "Guardar" })[0]).toBeEnabled();
    });

    it("guarda sin mandar el secreto si no se tocó, y con él (y vaciando el campo) si se pegó uno", async () => {
      const { api, user } = renderPantalla(<SecretsPage />, { sesion: edita, rutas: rutas([secreto()], GOOGLE, { "PUT /platform/google-oauth": {} }) });
      const id = await screen.findByLabelText("ID de cliente");
      await user.clear(id);
      await user.type(id, "  otro-id ");
      await user.click(screen.getAllByRole("button", { name: "Guardar" })[0]);
      expect(await screen.findByText(/Credenciales de Google guardadas y verificadas/)).toBeInTheDocument();
      expect(api.de("PUT /platform/google-oauth")[0].cuerpo).toEqual({ clientId: "otro-id", redirectUri: "https://app.test/oauth/google/callback" });

      await user.type(screen.getByLabelText("Reemplazar el secreto (opcional)"), "GOCSPX-nuevo");
      await user.click(screen.getAllByRole("button", { name: "Guardar" })[0]);
      await screen.findAllByText(/Credenciales de Google guardadas y verificadas/);
      expect(api.de("PUT /platform/google-oauth")[1].cuerpo).toMatchObject({ clientSecret: "GOCSPX-nuevo" });
      expect(screen.getByLabelText("Reemplazar el secreto (opcional)")).toHaveValue("");
    });

    it("si Google rechaza el par muestra el motivo", async () => {
      const { user } = renderPantalla(<SecretsPage />, {
        sesion: edita,
        rutas: rutas([secreto()], GOOGLE, { "PUT /platform/google-oauth": { status: 400, body: { error: "Google rechazó el ID o el secreto" } } }),
      });
      await user.type(await screen.findByLabelText("Reemplazar el secreto (opcional)"), "mal");
      await user.click(screen.getAllByRole("button", { name: "Guardar" })[0]);
      expect(await screen.findByText("Google rechazó el ID o el secreto")).toBeInTheDocument();
    });

    it("quitar lo guardado pide confirmación y avisa qué pasa según haya respaldo en el .env", async () => {
      const a = renderPantalla(<SecretsPage />, { sesion: edita, rutas: rutas([secreto()], { ...GOOGLE, respaldoEnEnv: true }, { "DELETE /platform/google-oauth": { status: 204 } }) });
      await a.user.click(await screen.findByRole("button", { name: "Quitar lo guardado" }));
      expect(await screen.findByText(/desde ahí se usan las variables GOOGLE_OAUTH_\* del .env/)).toBeInTheDocument();
      await a.user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Quitar" }));
      expect(await screen.findByText(/Se quitó la configuración guardada/)).toBeInTheDocument();
      expect(a.api.de("DELETE /platform/google-oauth")).toHaveLength(1);
      a.unmount();

      const b = renderPantalla(<SecretsPage />, { sesion: edita, rutas: rutas([secreto()], { ...GOOGLE, respaldoEnEnv: false }) });
      await b.user.click(await screen.findByRole("button", { name: "Quitar lo guardado" }));
      expect(await screen.findByText(/No hay variables GOOGLE_OAUTH_\* completas en el .env/)).toBeInTheDocument();
    });

    it("quien solo puede ver no tiene el formulario", async () => {
      renderPantalla(<SecretsPage />, { sesion: soloVer, rutas: rutas() });
      await screen.findByText("Google Calendar (OAuth)");
      expect(screen.queryByLabelText("ID de cliente")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Quitar lo guardado" })).not.toBeInTheDocument();
    });

    it("si la tarjeta no carga lo dice sin romper el resto de la pantalla", async () => {
      renderPantalla(<SecretsPage />, { sesion: soloVer, rutas: rutas([secreto()], { status: 500, body: { error: "No se pudo leer Google" } }) });
      expect(await screen.findByText("No se pudo leer Google")).toBeInTheDocument();
      expect(screen.getByText("Secreto de la app de Microsoft")).toBeInTheDocument();
    });
  });
});
