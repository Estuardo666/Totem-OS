"use client";

import * as React from "react";
import { ChevronDown } from "lucide-react";
import { ClientAvatar } from "@/components/shared/client-avatar";
import { Input } from "@/components/ui/input";
import { ExitGhost } from "@/components/ui/exit-ghost";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { selectTriggerClassName } from "@/components/ui/select";
import { matchesSearch, searchClients } from "@/lib/client-search";
import { cn, withoutShape } from "@/lib/utils";

export interface ClientSelectItem {
  id: string;
  name: string;
  logo?: string | null;
  color?: string | null;
}

interface FixedOption {
  value: string;
  label: string;
}

interface ClientSelectProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "value" | "onChange" | "children"> {
  clients: readonly ClientSelectItem[];
  value: string | null | undefined;
  onValueChange: (value: string) => void;
  placeholder?: string;
  /** Opciones antes de la lista: "Todos los clientes", "Sin cliente"… */
  leadingOptions?: readonly FixedOption[];
  /** Opciones al final, visibles aunque la búsqueda no encuentre nada: "Otros"… */
  trailingOptions?: readonly FixedOption[];
  /** La lista aún se está cargando. */
  loading?: boolean;
}

type Row = { value: string; label: string; client?: ClientSelectItem };

const DESKTOP = "(hover: hover) and (pointer: fine)";

/**
 * Selector de cliente único para toda la app: siempre con buscador y foto.
 * La búsqueda ignora tildes y mayúsculas y encuentra cualquier parte del nombre.
 */
export const ClientSelect = React.forwardRef<HTMLButtonElement, ClientSelectProps>(function ClientSelect(
  {
    clients,
    value,
    onValueChange,
    placeholder = "Selecciona un cliente",
    leadingOptions = [],
    trailingOptions = [],
    loading = false,
    disabled,
    className,
    onKeyDown,
    ...props
  },
  ref
) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [activeValue, setActiveValue] = React.useState<string | null>(null);
  const listId = React.useId();
  const contentRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);

  const matches = React.useMemo(() => searchClients(clients, query), [clients, query]);
  const rows: Row[] = [
    ...leadingOptions.filter((option) => matchesSearch(option.label, query)),
    ...matches.map((client) => ({ value: client.id, label: client.name, client })),
    ...trailingOptions,
  ];
  // Si lo resaltado deja de estar en la lista, pasa al primer resultado.
  const activeIndex = Math.max(0, rows.findIndex((row) => row.value === activeValue));
  const activeRow = rows[activeIndex];

  const selectedClient = clients.find((client) => client.id === value);
  const selectedLabel =
    selectedClient?.name ?? [...leadingOptions, ...trailingOptions].find((option) => option.value === value)?.label;

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setQuery("");
      setActiveValue(value ?? null);
    }
    setOpen(next);
  };

  const choose = (next: string) => {
    setOpen(false);
    onValueChange(next);
  };

  React.useEffect(() => {
    if (!open || !activeRow) return;
    listRef.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  }, [open, activeRow?.value, activeRow]);

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const last = rows.length - 1;
    const target: Record<string, number> = {
      ArrowDown: activeIndex >= last ? 0 : activeIndex + 1,
      ArrowUp: activeIndex <= 0 ? last : activeIndex - 1,
      PageDown: Math.min(last, activeIndex + 6),
      PageUp: Math.max(0, activeIndex - 6),
    };
    if (event.key in target) {
      event.preventDefault();
      if (last >= 0) setActiveValue(rows[target[event.key]].value);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      // Nunca enviar el formulario que contiene el selector.
      event.preventDefault();
      if (activeRow) choose(activeRow.value);
    }
  };

  return (
    // modal: dentro de un diálogo, la lista conserva su propio desplazamiento.
    <Popover modal open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          {...props}
          ref={ref}
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          disabled={disabled}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (event.defaultPrevented) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              handleOpenChange(true);
            }
          }}
          className={cn(selectTriggerClassName, "gap-2 text-left", withoutShape(className))}
        >
          {selectedClient ? (
            // "!": el estilo común del botón convierte su primer span en -webkit-box.
            <span className="!flex min-w-0 items-center gap-2">
              <ClientAvatar {...selectedClient} size="sm" />
              <span className="truncate">{selectedClient.name}</span>
            </span>
          ) : (
            <span className={cn("truncate", !selectedLabel && "text-muted-foreground")}>
              {selectedLabel ?? (loading ? "Cargando clientes..." : placeholder)}
            </span>
          )}
          <ChevronDown aria-hidden className="h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        align="start"
        sideOffset={6}
        collisionPadding={12}
        aria-label="Elegir cliente"
        // Se cierra al instante para devolver los clics; ExitGhost pone la animación de salida.
        className="flex data-[state=closed]:!animate-none max-h-[min(24rem,var(--radix-popover-content-available-height))] w-[max(16rem,var(--radix-popover-trigger-width))] max-w-[calc(100vw-1.5rem)] flex-col border-0 p-2 shadow-[0_24px_64px_-16px_rgba(16,16,20,0.28),0_2px_6px_rgba(16,16,20,0.06)]"
        onOpenAutoFocus={(event) => {
          // Con el dedo no se abre el teclado hasta tocar el buscador.
          event.preventDefault();
          (window.matchMedia(DESKTOP).matches ? inputRef.current : contentRef.current)?.focus();
        }}
      >
        <ExitGhost />
        <Input
          ref={inputRef}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveValue(null);
            listRef.current?.scrollTo({ top: 0 });
          }}
          onKeyDown={handleSearchKeyDown}
          placeholder="Buscar cliente"
          aria-label="Buscar cliente"
          aria-controls={listId}
          aria-activedescendant={activeRow ? `${listId}-${activeIndex}` : undefined}
          autoComplete="off"
          enterKeyHint="done"
          className="h-10 shrink-0"
        />
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="Clientes"
          className="mt-1.5 min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          {rows.map((row, index) => {
            const isSelected = row.value === (value ?? null);
            const isActive = index === activeIndex;
            return (
              <React.Fragment key={row.value}>
                {matches.length === 0 && index === rows.length - trailingOptions.length ? <NoResults loading={loading} /> : null}
                <div
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={isSelected}
                  data-active={isActive ? "" : undefined}
                  onPointerMove={(event) => {
                    if (event.pointerType === "mouse" && !isActive) setActiveValue(row.value);
                  }}
                  onClick={() => choose(row.value)}
                  className={cn(
                    "flex min-h-10 cursor-pointer select-none items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-sm",
                    isActive && "bg-primary/[0.08]",
                    isSelected && "font-semibold text-primary"
                  )}
                >
                  {row.client ? <ClientAvatar {...row.client} size={28} /> : null}
                  <span className="min-w-0 break-words">{row.label}</span>
                </div>
              </React.Fragment>
            );
          })}
          {matches.length === 0 && trailingOptions.length === 0 ? <NoResults loading={loading} /> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
});

function NoResults({ loading }: { loading: boolean }) {
  return (
    <p role="status" className="px-2.5 py-3 text-sm text-muted-foreground">
      {loading ? "Cargando clientes..." : "Sin resultados"}
    </p>
  );
}
