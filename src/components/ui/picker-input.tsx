"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  addDays,
  addMonths,
  clampToRange,
  dayKey,
  firstWeekday,
  isOutOfRange,
  MONTHS_SHORT,
  parseDay,
  parseTime,
  thisMonthKey,
  timeKey,
  todayKey,
  WEEKDAYS,
} from "@/lib/date-picker";
import { daysInPeriod, parsePeriod, periodKey, periodLabel, shiftPeriod, type Period } from "@/lib/finance-periods";
import { cn } from "@/lib/utils";

export type PickerType = "date" | "month" | "time";

export interface PickerInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  type: PickerType;
  /** Muestra "Borrar". Desactívalo donde el campo no pueda quedar vacío. */
  clearable?: boolean;
}

/** Con el dedo se conserva el selector del teléfono; debe coincidir con globals.css. */
const DESKTOP = "(min-width: 769px) and (hover: hover) and (pointer: fine)";
const PANEL_LABEL: Record<PickerType, string> = { date: "Elegir fecha", month: "Elegir mes", time: "Elegir hora" };

const cell =
  "inline-flex items-center justify-center rounded-control-sm text-sm tabular-nums outline-none hover:bg-primary/[0.1] focus-visible:ring-2 focus-visible:ring-primary/40 disabled:pointer-events-none disabled:opacity-30";
const cellSelected = "bg-primary font-semibold text-primary-foreground hover:bg-primary";
const cellToday = "bg-primary/[0.08] font-semibold";
const footerButton =
  "rounded-control-sm px-3 py-1.5 text-sm font-medium outline-none hover:bg-primary/[0.1] focus-visible:ring-2 focus-visible:ring-primary/40";

/**
 * Campo de fecha, mes u hora. El campo sigue siendo el nativo: se puede escribir
 * con el teclado y conserva su formato y validación. En escritorio, en lugar del
 * selector del navegador se abre un panel propio.
 */
export const PickerInput = React.forwardRef<HTMLInputElement, PickerInputProps>(
  ({ type, clearable = true, onClick, onKeyDown, onInput, value, min, max, ...props }, forwardedRef) => {
    const inputRef = React.useRef<HTMLInputElement | null>(null);
    const [open, setOpen] = React.useState(false);
    const [liveValue, setLiveValue] = React.useState("");
    /** El panel toma el foco solo si se abrió con el teclado: con el ratón se puede seguir escribiendo. */
    const byKeyboard = React.useRef(false);
    const panelRef = React.useRef<HTMLDivElement>(null);
    const focusPanel = () => {
      if (byKeyboard.current) panelRef.current?.querySelector<HTMLElement>("[data-cursor]")?.focus();
    };
    // Al reabrirlo mientras aún se cierra, el panel no vuelve a montarse ni pide el foco.
    React.useEffect(() => {
      if (open) focusPanel();
    }, [open]);

    const setRefs = React.useCallback(
      (node: HTMLInputElement | null) => {
        inputRef.current = node;
        if (typeof forwardedRef === "function") forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
      },
      [forwardedRef]
    );

    const show = (keyboard: boolean) => {
      const input = inputRef.current;
      if (!input || input.disabled || input.readOnly || !window.matchMedia(DESKTOP).matches) return false;
      byKeyboard.current = keyboard;
      setLiveValue(input.value);
      setOpen(true);
      return true;
    };

    /** Escribe en el campo nativo y avisa a React como si lo hubiera hecho el usuario. */
    const commit = (next: string, close = true) => {
      const input = inputRef.current;
      if (input && input.value !== next) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, next);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (close) setOpen(false);
    };

    const panel = {
      value: typeof value === "string" ? value : liveValue,
      min: min === undefined ? undefined : String(min),
      max: max === undefined ? undefined : String(max),
      commit,
    };
    const current = type === "date" ? todayKey() : thisMonthKey();
    const canClear = clearable && !props.required && panel.value !== "";
    const canJump = type !== "time" && !isOutOfRange(current, panel.min, panel.max);

    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <input
            {...props}
            ref={setRefs}
            type={type}
            value={value}
            min={min}
            max={max}
            aria-haspopup="dialog"
            onInput={(event) => {
              setLiveValue(event.currentTarget.value);
              onInput?.(event);
            }}
            onClick={(event) => {
              onClick?.(event);
              // Evita que el navegador abra también el suyo.
              if (!event.defaultPrevented && show(false)) event.preventDefault();
            }}
            onKeyDown={(event) => {
              onKeyDown?.(event);
              if (event.defaultPrevented) return;
              const opens = event.key === " " || event.key === "F4" || (event.altKey && event.key === "ArrowDown");
              if (opens && show(true)) event.preventDefault();
            }}
          />
        </PopoverAnchor>
        <PopoverContent
          ref={panelRef}
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={PANEL_LABEL[type]}
          className="w-auto border-0 p-3 shadow-[0_24px_64px_-16px_rgba(16,16,20,0.28),0_2px_6px_rgba(16,16,20,0.06)]"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            focusPanel();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (byKeyboard.current) inputRef.current?.focus();
          }}
          onInteractOutside={(event) => {
            if (inputRef.current?.contains(event.target as Node)) event.preventDefault();
          }}
        >
          {type === "date" ? <DatePanel {...panel} /> : type === "month" ? <MonthPanel {...panel} /> : <TimePanel {...panel} />}
          {canClear || canJump ? (
            <div className="mt-2 flex justify-between">
              {canClear ? (
                <button type="button" className={cn(footerButton, "text-muted-foreground")} onClick={() => commit("")}>
                  Borrar
                </button>
              ) : (
                <span />
              )}
              {canJump ? (
                <button type="button" className={footerButton} onClick={() => commit(current)}>
                  {type === "date" ? "Hoy" : "Este mes"}
                </button>
              ) : null}
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
    );
  }
);
PickerInput.displayName = "PickerInput";

type PanelProps = {
  value: string;
  min?: string;
  max?: string;
  commit: (next: string, close?: boolean) => void;
};

/** Encabezado con el mes o el año y las flechas para moverse. */
function PanelHeader(props: {
  title: string;
  unit: string;
  onPrevious?: () => void;
  onNext?: () => void;
  onTitle?: () => void;
}) {
  const arrow = cn(cell, "size-9");
  return (
    <div className="mb-1 flex items-center justify-between">
      <button type="button" className={arrow} aria-label={`${props.unit} anterior`} disabled={!props.onPrevious} onClick={props.onPrevious}>
        <ChevronLeft className="size-4" />
      </button>
      {props.onTitle ? (
        <button type="button" className={cn(footerButton, "font-semibold first-letter:uppercase")} aria-label={`${props.title}, elegir otro mes`} onClick={props.onTitle}>
          {props.title}
        </button>
      ) : (
        <span className="text-sm font-semibold tabular-nums" aria-live="polite">{props.title}</span>
      )}
      <button type="button" className={arrow} aria-label={`${props.unit} siguiente`} disabled={!props.onNext} onClick={props.onNext}>
        <ChevronRight className="size-4" />
      </button>
    </div>
  );
}

function DatePanel({ value, min, max, commit }: PanelProps) {
  const today = todayKey();
  const selected = parseDay(value) ? value : null;
  const [cursor, setCursor] = React.useState(() => clampToRange(selected ?? today, min, max));
  const [pickingMonth, setPickingMonth] = React.useState(false);
  const gridRef = React.useRef<HTMLDivElement>(null);
  const moveFocus = React.useRef(false);

  // Al escribir en el campo, el calendario acompaña.
  React.useEffect(() => {
    if (selected) setCursor(selected);
  }, [selected]);

  React.useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    gridRef.current?.querySelector<HTMLElement>("[data-cursor]")?.focus();
  }, [cursor]);

  const { year, month } = parseDay(cursor)!;
  const period: Period = { year, month };
  const canShift = (months: number) => {
    const target = shiftPeriod(period, months);
    return !isOutOfRange(periodKey(target), min?.slice(0, 7), max?.slice(0, 7));
  };
  const shift = (months: number) => setCursor(clampToRange(addMonths(cursor, months), min, max));

  if (pickingMonth) {
    return (
      <MonthPanel
        value={periodKey(period)}
        min={min?.slice(0, 7)}
        max={max?.slice(0, 7)}
        commit={(next) => {
          setCursor(clampToRange(`${next}-01`, min, max));
          setPickingMonth(false);
        }}
      />
    );
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    const column = (firstWeekday(period) + parseDay(cursor)!.day - 1) % 7;
    const next: Record<string, () => string> = {
      ArrowLeft: () => addDays(cursor, -1),
      ArrowRight: () => addDays(cursor, 1),
      ArrowUp: () => addDays(cursor, -7),
      ArrowDown: () => addDays(cursor, 7),
      Home: () => addDays(cursor, -column),
      End: () => addDays(cursor, 6 - column),
      PageUp: () => addMonths(cursor, event.shiftKey ? -12 : -1),
      PageDown: () => addMonths(cursor, event.shiftKey ? 12 : 1),
    };
    if (!next[event.key]) return;
    event.preventDefault();
    moveFocus.current = true;
    setCursor(clampToRange(next[event.key](), min, max));
  };

  return (
    <div>
      <PanelHeader
        title={periodLabel(period)}
        unit="Mes"
        onTitle={() => setPickingMonth(true)}
        onPrevious={canShift(-1) ? () => shift(-1) : undefined}
        onNext={canShift(1) ? () => shift(1) : undefined}
      />
      <div className="grid grid-cols-7" aria-hidden>
        {WEEKDAYS.map((name) => (
          <span key={name} className="flex h-7 w-9 items-center justify-center text-xs text-muted-foreground">
            {name === "miércoles" ? "X" : name[0].toUpperCase()}
          </span>
        ))}
      </div>
      {/* Seis filas siempre: el panel no cambia de alto al pasar de mes. */}
      <div ref={gridRef} role="group" aria-label={periodLabel(period)} className="grid h-[216px] grid-cols-7 content-start" onKeyDown={onKeyDown}>
        {Array.from({ length: daysInPeriod(period) }, (_, index) => {
          const key = dayKey(period, index + 1);
          const weekday = (firstWeekday(period) + index) % 7;
          return (
            <button
              key={key}
              type="button"
              data-cursor={key === cursor ? "" : undefined}
              tabIndex={key === cursor ? 0 : -1}
              aria-label={`${WEEKDAYS[weekday]} ${index + 1} de ${periodLabel(period)}`}
              aria-pressed={key === selected}
              aria-current={key === today ? "date" : undefined}
              disabled={isOutOfRange(key, min, max)}
              style={index === 0 ? { gridColumnStart: weekday + 1 } : undefined}
              className={cn(cell, "size-9", key === today && cellToday, key === selected && cellSelected)}
              onClick={() => commit(key)}
            >
              {index + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function MonthPanel({ value, min, max, commit }: PanelProps) {
  const current = thisMonthKey();
  const selected = parsePeriod(value) ? value : null;
  const [cursor, setCursor] = React.useState(() => clampToRange(selected ?? current, min, max));
  const gridRef = React.useRef<HTMLDivElement>(null);
  const moveFocus = React.useRef(false);

  React.useEffect(() => {
    if (selected) setCursor(selected);
  }, [selected]);

  React.useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    gridRef.current?.querySelector<HTMLElement>("[data-cursor]")?.focus();
  }, [cursor]);

  const period = parsePeriod(cursor)!;
  const move = (months: number) => setCursor(clampToRange(periodKey(shiftPeriod(period, months)), min, max));
  const canShiftYear = (years: number) =>
    !isOutOfRange(String(period.year + years), min?.slice(0, 4), max?.slice(0, 4));

  const onKeyDown = (event: React.KeyboardEvent) => {
    const step: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4,
      Home: 1 - period.month, End: 12 - period.month, PageUp: -12, PageDown: 12,
    };
    if (step[event.key] === undefined) return;
    event.preventDefault();
    moveFocus.current = true;
    move(step[event.key]);
  };

  return (
    <div className="w-[252px]">
      <PanelHeader
        title={String(period.year)}
        unit="Año"
        onPrevious={canShiftYear(-1) ? () => move(-12) : undefined}
        onNext={canShiftYear(1) ? () => move(12) : undefined}
      />
      <div ref={gridRef} role="group" aria-label={String(period.year)} className="grid grid-cols-4 gap-1" onKeyDown={onKeyDown}>
        {MONTHS_SHORT.map((name, index) => {
          const key = periodKey({ year: period.year, month: index + 1 });
          return (
            <button
              key={key}
              type="button"
              data-cursor={key === cursor ? "" : undefined}
              tabIndex={key === cursor ? 0 : -1}
              aria-label={periodLabel({ year: period.year, month: index + 1 })}
              aria-pressed={key === selected}
              aria-current={key === current ? "date" : undefined}
              disabled={isOutOfRange(key, min, max)}
              className={cn(cell, "h-10", key === current && cellToday, key === selected && cellSelected)}
              onClick={() => commit(key)}
            >
              {name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const MINUTES = Array.from({ length: 12 }, (_, index) => index * 5);

function TimePanel({ value, min, max, commit }: PanelProps) {
  const time = parseTime(value);
  // El campo nativo muestra 12 o 24 horas según el navegador: el panel usa lo mismo.
  const hour12 = React.useMemo(() => new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 ?? false, []);
  const hourLabel = (hour: number) => (hour12 ? String(hour % 12 || 12) : String(hour).padStart(2, "0"));

  const hours = (label: string, from: number) => (
    <div role="group" aria-label={label}>
      <p className="mb-1 text-xs text-muted-foreground">{label}</p>
      <div className="grid grid-cols-6">
        {Array.from({ length: 12 }, (_, index) => from + index).map((hour) => (
          <button
            key={hour}
            type="button"
            data-cursor={hour === (time?.hour ?? 8) ? "" : undefined}
            aria-label={`${hourLabel(hour)}${hour12 ? (hour < 12 ? " de la mañana" : " de la tarde") : " horas"}`}
            aria-pressed={hour === time?.hour}
            disabled={isOutOfRange(timeKey(hour, 59), min) || isOutOfRange(timeKey(hour, 0), undefined, max)}
            className={cn(cell, "size-9", hour === time?.hour && cellSelected)}
            onClick={() => commit(clampToRange(timeKey(hour, time?.minute ?? 0), min, max), false)}
          >
            {hourLabel(hour)}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-3">
      {hours(hour12 ? "Mañana (a. m.)" : "Mañana", 0)}
      {hours(hour12 ? "Tarde (p. m.)" : "Tarde", 12)}
      <div role="group" aria-label="Minutos">
        <p className="mb-1 text-xs text-muted-foreground">Minutos</p>
        <div className="grid grid-cols-6">
          {MINUTES.map((minute) => (
            <button
              key={minute}
              type="button"
              aria-label={`${minute} minutos`}
              aria-pressed={minute === time?.minute}
              disabled={!time || isOutOfRange(timeKey(time.hour, minute), min, max)}
              className={cn(cell, "size-9", minute === time?.minute && cellSelected)}
              onClick={() => time && commit(timeKey(time.hour, minute))}
            >
              {String(minute).padStart(2, "0")}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
