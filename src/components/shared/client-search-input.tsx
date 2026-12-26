"use client";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface ClientSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}

/** Buscador para las listas y tablas que muestran todos los clientes. */
export function ClientSearchInput({ value, onChange, className }: ClientSearchInputProps) {
  return (
    <Input
      type="search"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder="Buscar cliente"
      aria-label="Buscar cliente"
      autoComplete="off"
      className={cn("w-full sm:w-64", className)}
    />
  );
}

export function NoClientMatches({ query }: { query: string }) {
  return (
    <p role="status" className="py-6 text-center text-sm text-muted-foreground">
      Ningún cliente coincide con “{query.trim()}”.
    </p>
  );
}
