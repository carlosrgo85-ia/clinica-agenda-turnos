import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuthProvider, type SessionUser } from "../auth/AuthContext";
import { Toaster } from "../components/ui/toaster";
import { TooltipProvider } from "../components/ui/tooltip";
import { installFakeApi, type FakeApi, type Manejador } from "./fake-api";

/** Un usuario de clínica con todos los permisos que se le pasen (por defecto, los que se indiquen en cada prueba). */
export function usuario(over: Partial<SessionUser> & { permissions?: string[] } = {}): SessionUser {
  return {
    id: "u1",
    clinicId: "c1",
    email: "ana@clinica.test",
    name: "Ana",
    permissions: [],
    ...over,
  };
}

/**
 * Dibuja una pantalla con lo mismo que la aplicación real: el router, la sesión (`AuthProvider`, que
 * pide `/auth/me` a la API falsa), el menú de avisos y los tooltips. Devuelve la API falsa para poder
 * mirar qué pidió la pantalla, y un `user` de `user-event` para interactuar.
 *
 * ```ts
 * const { api, user } = renderPantalla(<UsersPage />, {
 *   sesion: usuario({ permissions: ["usuarios.ver"] }),
 *   rutas: { "GET /dashboard/clinics/c1/users": [] },
 * });
 * ```
 */
export function renderPantalla(
  ui: ReactElement,
  opciones: {
    sesion: SessionUser | null;
    rutas?: Record<string, Manejador>;
    /** La URL inicial (por defecto «/»). */
    ruta?: string;
  }
): { api: FakeApi; user: ReturnType<typeof userEvent.setup> } & ReturnType<typeof render> {
  const api = installFakeApi({
    "GET /auth/me": opciones.sesion ?? { status: 401, body: { error: "No autenticado" } },
    ...(opciones.rutas ?? {}),
  });
  const user = userEvent.setup();
  const vista = render(
    <MemoryRouter initialEntries={[opciones.ruta ?? "/"]}>
      <AuthProvider>
        <TooltipProvider>
          {ui}
          <Toaster />
        </TooltipProvider>
      </AuthProvider>
    </MemoryRouter>
  );
  return { api, user, ...vista };
}
