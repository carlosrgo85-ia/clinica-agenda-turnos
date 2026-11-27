import { CircleHelp } from "lucide-react";
import { EmptyState } from "../components/ui/empty-state";

/**
 * Ayuda. Por ahora es un marcador: el módulo de ayuda está pendiente (ver «Módulo de ayuda» en CLAUDE.md).
 *
 * Es de uso privado: vive adentro de `RequireAuth` (solo usuarios con sesión) y cuando tenga contenido real no debe
 * salir en el bundle público ni en una página sin login: el contenido se pedirá a la API, detrás de `authenticate`.
 */
export function HelpPage() {
  return (
    <div>
      <h1>Ayuda</h1>
      <EmptyState
        icon={CircleHelp}
        title="La ayuda está en preparación"
        description="Estamos armando las guías de Pontic. Mientras tanto, si tienes una duda, escríbenos a avisos@pontic.com.mx."
      />
    </div>
  );
}
