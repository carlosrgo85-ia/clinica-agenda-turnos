import { useMemo, useState } from "react";
import { aplicarAMarcados, filtrarItems } from "../lib/checklist-filter";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export interface CheckListItem {
  id: string;
  label: string;
}

/** Desde cuántos elementos aparece el buscador (con pocos no hace falta). */
const MIN_PARA_BUSCAR = 8;

/**
 * Una lista de casillas para elegir varios elementos (los servicios de un profesional, los profesionales de un servicio o de un
 * bloqueo). `value` son los ids marcados.
 *
 * Pensada para listas largas: va en una caja con scroll y en varias columnas si hay lugar, con un contador, «Marcar todos» / «Quitar todos»
 * y, desde 8 elementos, un buscador sin acentos ni mayúsculas. «Marcar todos» y «Quitar todos» actúan sobre lo que muestra el
 * buscador, y filtrar nunca desmarca lo que quedó oculto.
 */
export function CheckList(props: {
  idPrefix: string;
  items: CheckListItem[];
  value: string[];
  onChange: (value: string[]) => void;
  /** Forzar o quitar el buscador. Por defecto aparece con más de 8 elementos. */
  searchable?: boolean;
}) {
  const [texto, setTexto] = useState("");
  const [soloMarcados, setSoloMarcados] = useState(false);

  const conBuscador = props.searchable ?? props.items.length > MIN_PARA_BUSCAR;
  const visibles = useMemo(() => {
    const porTexto = conBuscador ? filtrarItems(props.items, texto) : props.items;
    return soloMarcados ? porTexto.filter((i) => props.value.includes(i.id)) : porTexto;
  }, [props.items, props.value, texto, soloMarcados, conBuscador]);
  const largo = props.items.length > MIN_PARA_BUSCAR;

  function toggle(id: string, marcado: boolean) {
    props.onChange(marcado ? [...props.value, id] : props.value.filter((v) => v !== id));
  }

  return (
    <div>
      {largo && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 6 }}>
          {conBuscador && (
            <Input
              aria-label="Buscar en la lista"
              placeholder="Buscar…"
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              style={{ maxWidth: 240 }}
            />
          )}
          <Button type="button" variant="outline" onClick={() => props.onChange(aplicarAMarcados(props.value, visibles, true))}>
            Marcar todos
          </Button>
          <Button type="button" variant="outline" onClick={() => props.onChange(aplicarAMarcados(props.value, visibles, false))}>
            Quitar todos
          </Button>
          <label className="muted" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: "0.9em" }}>
            <input type="checkbox" checked={soloMarcados} onChange={(e) => setSoloMarcados(e.target.checked)} /> Solo los marcados
          </label>
          <span className="muted" style={{ fontSize: "0.9em", marginLeft: "auto" }}>
            {props.value.length} de {props.items.length} marcados
          </span>
        </div>
      )}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
          gap: "6px 16px",
          ...(largo ? { maxHeight: 280, overflowY: "auto", border: "1px solid var(--border, #e5e5e5)", borderRadius: 8, padding: 10 } : {}),
        }}
      >
        {visibles.map((item) => (
          <div className="checkbox-field" key={item.id}>
            <Checkbox
              id={`${props.idPrefix}-${item.id}`}
              checked={props.value.includes(item.id)}
              onCheckedChange={(v) => toggle(item.id, v === true)}
            />
            <Label htmlFor={`${props.idPrefix}-${item.id}`}>{item.label}</Label>
          </div>
        ))}
        {visibles.length === 0 && <p className="muted" style={{ margin: 0 }}>Nada coincide con la búsqueda.</p>}
      </div>
    </div>
  );
}
