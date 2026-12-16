import { afterEach } from "vitest";

/**
 * Preparación común de las pruebas. Las de lógica pura corren en Node y no necesitan nada de esto;
 * las de pantalla (`// @vitest-environment jsdom`) necesitan que jsdom tenga lo que los componentes de
 * Radix esperan del navegador.
 */
if (typeof document !== "undefined") {
  // Matchers `toBeInTheDocument`, `toBeDisabled`, etc.
  await import("@testing-library/jest-dom/vitest");
  const { cleanup, configure } = await import("@testing-library/react");
  // Con el backend corriendo en paralelo (`npm test` de la raíz) la máquina va cargada: un segundo no alcanza
  // para que aparezca algo que sale con una pausa (la búsqueda espera 250 ms) o tras varias interacciones.
  configure({ asyncUtilTimeout: 5000 });
  const { toast } = await import("sonner");
  afterEach(() => {
    cleanup();
    // Los avisos viven en un almacén global de sonner: sin esto, el de una prueba aparece en la siguiente.
    toast.dismiss();
  });

  // jsdom no trae estas APIs y Radix (Select, Dialog, Popover) las usa al abrir.
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.setPointerCapture ??= () => {};
  // jsdom no calcula layout: sin esto algunos componentes miden 0 y no se dibujan.
  window.HTMLElement.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON() {} });
}
