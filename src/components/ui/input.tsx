import * as React from "react";

import { PickerInput, type PickerType } from "@/components/ui/picker-input";
import { cn, withoutShape } from "@/lib/utils";

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  /** Solo en campos de fecha, mes u hora: ofrece "Borrar" en el panel. */
  clearable?: boolean;
}

function normalizeDecimalSeparator(input: HTMLInputElement) {
  if (input.type !== "number" || !input.value.includes(",")) {
    return;
  }

  input.value = input.value.replace(/,/g, ".");
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, inputMode, onChange, onInput, clearable, ...props }, ref) => {
    const shape = cn(
      "flex h-10 w-full min-w-0 rounded-control border border-transparent bg-foreground/[0.045] px-4 py-2 text-sm text-foreground file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground hover:bg-primary/[0.1] focus:bg-card focus:outline-none focus:ring-2 focus:ring-primary/35 disabled:cursor-not-allowed disabled:opacity-50 transition-colors duration-260 ease-soft",
      withoutShape(className)
    );

    if (type === "date" || type === "month" || type === "time") {
      return <PickerInput {...props} ref={ref} type={type as PickerType} clearable={clearable} className={shape} onChange={onChange} onInput={onInput} />;
    }

    return (
      <input
        type={type}
        inputMode={inputMode ?? (type === "number" ? "decimal" : undefined)}
        className={shape}
        ref={ref}
        {...props}
        onInput={(event) => {
          normalizeDecimalSeparator(event.currentTarget);
          onInput?.(event);
        }}
        onChange={(event) => {
          normalizeDecimalSeparator(event.currentTarget);
          onChange?.(event);
        }}
      />
    );
  }
);
Input.displayName = "Input";

export { Input };

















