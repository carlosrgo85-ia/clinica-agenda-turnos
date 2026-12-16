import { afterEach, vi } from "vitest";

/**
 * Una API falsa para las pruebas de pantalla: reemplaza `fetch` y contesta según una tabla de rutas.
 * Las pantallas usan el cliente real (`api/client.ts`), así que se prueba también cómo arma los
 * pedidos y cómo traduce los errores; solo la red es de mentira.
 *
 * Una ruta que la prueba no declaró **falla la prueba** (responde 599 y queda en `sinManejar`): una
 * pantalla que pide algo que nadie esperaba es justo lo que hay que enterarse.
 */

export type Respuesta = unknown | { status: number; body?: unknown };
export type Manejador = Respuesta | ((pedido: Pedido) => Respuesta | Promise<Respuesta>);

export interface Pedido {
  metodo: string;
  ruta: string;
  /** Los `:parametros` de la ruta declarada. */
  params: Record<string, string>;
  query: URLSearchParams;
  /** El cuerpo, ya interpretado como JSON (o undefined). */
  cuerpo: unknown;
}

export interface FakeApi {
  /** Todo lo que la pantalla pidió, en orden. */
  llamadas: Pedido[];
  /** Pedidos a rutas que la prueba no declaró. Tiene que quedar vacío. */
  sinManejar: string[];
  /** Los pedidos de un método y ruta (`"PUT /dashboard/clinics/:id/x"`). */
  de(clave: string): Pedido[];
}

function compilar(patron: string) {
  const nombres: string[] = [];
  const re = new RegExp(
    "^" +
      patron.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:([A-Za-z]+)/g, (_m, n: string) => {
        nombres.push(n);
        return "([^/]+)";
      }) +
      "$"
  );
  return { re, nombres };
}

export function installFakeApi(rutas: Record<string, Manejador>): FakeApi {
  const tabla = Object.entries(rutas).map(([clave, manejador]) => {
    const [metodo, ...resto] = clave.split(" ");
    return { metodo, manejador, clave, ...compilar(resto.join(" ")) };
  });
  const api: FakeApi = {
    llamadas: [],
    sinManejar: [],
    de: (clave) => api.llamadas.filter((l) => `${l.metodo} ${l.ruta}` === clave || coincide(clave, l)),
  };

  function coincide(clave: string, l: Pedido): boolean {
    const [metodo, ...resto] = clave.split(" ");
    const { re } = compilar(resto.join(" "));
    return metodo === l.metodo && re.test(l.ruta);
  }

  const fake = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const metodo = (init?.method ?? "GET").toUpperCase();
    const ruta = url.pathname;
    const destino = tabla.find((t) => t.metodo === metodo && t.re.test(ruta));
    let cuerpo: unknown;
    try {
      cuerpo = init?.body ? JSON.parse(String(init.body)) : undefined;
    } catch {
      cuerpo = init?.body;
    }
    if (!destino) {
      api.sinManejar.push(`${metodo} ${ruta}`);
      return new Response(JSON.stringify({ error: `Ruta sin declarar en la prueba: ${metodo} ${ruta}` }), { status: 599 });
    }
    const m = ruta.match(destino.re)!;
    const params = Object.fromEntries(destino.nombres.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
    const pedido: Pedido = { metodo, ruta, params, query: url.searchParams, cuerpo };
    api.llamadas.push(pedido);

    const r = typeof destino.manejador === "function" ? await destino.manejador(pedido) : destino.manejador;
    if (r && typeof r === "object" && "status" in r && typeof (r as { status: unknown }).status === "number") {
      const { status, body } = r as { status: number; body?: unknown };
      return status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body ?? {}), { status });
    }
    return new Response(JSON.stringify(r ?? {}), { status: 200 });
  });

  vi.stubGlobal("fetch", fake);
  afterEachRestore();
  return api;
}

let registrado = false;
function afterEachRestore() {
  if (registrado) return;
  registrado = true;
  afterEach(() => {
    vi.unstubAllGlobals();
    registrado = false;
  });
}
