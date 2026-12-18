import { Link, Navigate, useLocation } from "react-router-dom";

/**
 * Una dirección que la aplicación no conoce. Antes no había ninguna ruta «comodín» y la pantalla quedaba **en blanco, sin ningún mensaje**: así
 * se veía un enlace de cobro que apuntaba a una pantalla que no existe (2026-12-18).
 */
export function NotFoundPage() {
  return (
    <div style={{ maxWidth: 480, margin: "48px auto", textAlign: "center" }}>
      <h1>Esta página no existe</h1>
      <p className="muted">La dirección que abriste no corresponde a ninguna pantalla de la aplicación.</p>
      <Link to="/">Ir al inicio</Link>
    </div>
  );
}

/** `/settings` fue un enlace mal armado que llegó a salir en pagos y avisos: se manda a Configuración **conservando** lo que traía (`?cobro=ok`). */
export function RedirectToConfiguration() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: "/configuration", search }} replace />;
}
