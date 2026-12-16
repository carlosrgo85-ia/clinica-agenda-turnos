import { useLocation } from "react-router-dom";

/** Muestra la ruta actual (con su query): así una prueba comprueba a dónde navegó la pantalla. */
export function Ubicacion() {
  const l = useLocation();
  return <output data-testid="ubicacion">{l.pathname + l.search}</output>;
}
