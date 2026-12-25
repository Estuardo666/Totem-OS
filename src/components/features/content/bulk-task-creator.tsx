"use client";

import { useMemo, useState, useTransition } from "react";
import type { Client } from "@prisma/client";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { createTasksBatch } from "@/actions/content-actions";
import { formatBulkTaskDate, parseBulkTaskDate } from "@/lib/content-bulk-date";
import type { ContentTaskType } from "@/types";
import { CheckCircle } from "lucide-react";

interface BulkTaskCreatorProps {
  clients: Client[];
  variant?: "card" | "dialog";
  showHeader?: boolean;
  onSuccess?: () => void;
}

interface ParsedTaskRow {
  clientName: string;
  clientId?: string;
  typeLabel?: string;
  type?: ContentTaskType;
  title?: string;
  scheduledAt?: Date;
  dueDate?: Date;
  error?: string;
  rawLine: string;
}

const DIACRITIC_REGEX = /[\u0300-\u036f]/g;

const TYPE_LABELS: Record<string, ContentTaskType> = {
  REEL: "REEL",
  FLYER: "FLYER",
  FLYERS: "FLYER",
  STORY: "STORY",
  STORIES: "STORY",
};

const capitalizeFirst = (value?: string | null) => {
  if (!value) return value ?? "";
  return value.charAt(0).toUpperCase() + value.slice(1);
};

const formatTypeLabel = (value?: string | null) => {
  if (!value) return "-";
  const lower = value.toString().toLowerCase();
  return capitalizeFirst(lower);
};

function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(DIACRITIC_REGEX, "")
    .toLowerCase()
    .trim();
}

export function BulkTaskCreator({ clients, variant = "card", showHeader = true, onSuccess }: BulkTaskCreatorProps) {
  const [rawInput, setRawInput] = useState("");
  const [parsedRows, setParsedRows] = useState<ParsedTaskRow[]>([]);
  const [isPending, startTransition] = useTransition();
  const { toast } = useToast();

  const isDialog = variant === "dialog";
  const shouldShowHeader = !isDialog && showHeader;

  const clientByName = useMemo(() => {
    const map = new Map<string, Client>();
    clients.forEach((client) => {
      map.set(normalize(client.name), client);
    });
    return map;
  }, [clients]);

  const clientById = useMemo(() => {
    const map = new Map<string, Client>();
    clients.forEach((client) => {
      map.set(client.id, client);
    });
    return map;
  }, [clients]);

  const validRows = useMemo(() => parsedRows.filter((row) => !row.error && row.clientId && row.type && row.title && row.scheduledAt), [parsedRows]);

  const currentClient = useMemo(() => {
    const firstWithClient = parsedRows.find((row) => row.clientId);
    if (!firstWithClient?.clientId) return null;
    const client = clientById.get(firstWithClient.clientId);
    return {
      name: client?.name ?? firstWithClient.clientName,
      logo: client?.logo,
      color: client?.color,
      initial: (client?.name ?? firstWithClient.clientName ?? "?").charAt(0).toUpperCase(),
    };
  }, [clientById, parsedRows]);

  const hasRows = parsedRows.length > 0;

  const handleParse = () => {
    if (!rawInput.trim()) {
      toast({
        variant: "destructive",
        title: "Sin texto",
        description: "Pega el listado de tareas para continuar",
      });
      return;
    }

    const lines = rawInput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    let currentClientName: string | null = null;
    const rows: ParsedTaskRow[] = [];

    for (const line of lines) {
      const commaCount = line.split(",").length - 1;
      const looksLikeTask = commaCount >= 2;

      if (!looksLikeTask) {
        currentClientName = line.replace(/:$/, "");
        continue;
      }

      const [typePart, titlePart, datePart] = line.split(",");
      const clientName = currentClientName ?? "(Sin cliente)";
      const normalizedClient = normalize(clientName);
      const client = clientByName.get(normalizedClient);

      const normalizedType = typePart?.replace(/[^a-zA-Z]/g, "").toUpperCase();
      const type = normalizedType ? TYPE_LABELS[normalizedType] : undefined;

      const title = titlePart?.trim();
      const { scheduled, due, error: dateError } = parseBulkTaskDate(datePart?.trim());

      const errors: string[] = [];
      if (!client) errors.push("Cliente no encontrado");
      if (!type) errors.push("Tipo inválido");
      if (!title) errors.push("Título faltante");
      if (dateError || !scheduled) errors.push(dateError ?? "Fecha inválida");

      rows.push({
        clientName,
        clientId: client?.id,
        typeLabel: typePart?.trim(),
        type,
        title,
        scheduledAt: scheduled,
        dueDate: due,
        rawLine: line,
        error: errors.length ? errors.join(" | ") : undefined,
      });
    }

    setParsedRows(rows);

    if (!rows.length) {
      toast({
        variant: "destructive",
        title: "Formato no reconocido",
        description: "Asegúrate de seguir el formato Cliente + líneas Tipo,Título,Fecha",
      });
    }
  };

  const handleCreate = () => {
    if (!validRows.length) {
      toast({
        variant: "destructive",
        title: "Sin filas válidas",
        description: "Corrige los errores antes de crear",
      });
      return;
    }

    startTransition(async () => {
      try {
        const payload = {
          tasks: validRows.map((row) => ({
            title: capitalizeFirst(row.title!),
            type: row.type!,
            clientId: row.clientId!,
            scheduledAt: row.scheduledAt?.toISOString(),
            dueDate: row.dueDate?.toISOString(),
            priority: "MEDIUM",
            status: "IDEA",
          })),
        };

        const result = await createTasksBatch(payload);
        if (result.success) {
          toast({
            title: `${result.data?.created.length ?? 0} tareas creadas`,
            description: (
              <div className="flex items-center gap-2">
                <CheckCircle className="h-4 w-4 text-green-600" />
                <span>
                  {result.data?.errors.length
                    ? `Algunas filas fallaron: ${result.data.errors.join("; ")}`
                    : "Se crearon todas las tareas exitosamente"}
                </span>
              </div>
            ),
          });
          setParsedRows([]);
          setRawInput("");
          onSuccess?.();
        } else {
          toast({
            variant: "destructive",
            title: "Error al crear tareas",
            description: result.error ?? "Intenta nuevamente",
          });
        }
      } catch (error) {
        toast({
          variant: "destructive",
          title: "Error inesperado",
          description: error instanceof Error ? error.message : "Intenta nuevamente",
        });
      }
    });
  };

  const body = (
    <div className="space-y-4">
      <div className="space-y-3.5">
        <Textarea
          value={rawInput}
          onChange={(event) => setRawInput(event.target.value)}
          placeholder={`Ejemplo:\nGermania\nReel,Nombre de la tarea, 03/02\nFlyer,Otra tarea, 15-02\nStory,Nueva campaña, 12 de febrero`}
          className="min-h-[160px] border-2 border-border rounded-2xl focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-0 bg-background/50 text-foreground placeholder:text-muted-foreground/60 resize-none"
        />
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={handleParse}
              disabled={isPending}
              className="w-full border-2 border-border rounded-full h-11 font-medium hover:bg-primary/[0.1] hover:border-border/60"
            >
              Analizar texto
            </Button>
            <Button 
              type="button" 
              onClick={handleCreate} 
              disabled={!hasRows || isPending} 
              className="w-full rounded-full h-11 font-medium bg-primary text-primary-foreground hover:bg-primary/85 shadow-md transition-all"
            >
              {isPending ? "Creando..." : `Crear ${validRows.length}`}
            </Button>
          </div>
          {hasRows && (
            <div className="px-4 py-2.5 rounded-xl bg-blue-50 dark:bg-muted border border-blue-200 dark:border-border">
              <p className="text-sm font-medium text-blue-700 dark:text-muted-foreground">
                {validRows.length} válidas / {parsedRows.length} totales
              </p>
            </div>
          )}
        </div>
      </div>

      {hasRows && (
        <div className="rounded-lg border border-border bg-gradient-to-br from-background to-background/50 overflow-hidden">
          <div className="max-h-[300px] overflow-y-auto custom-scroll">
            {currentClient && (
              <div className="flex flex-col items-center gap-2 px-6 py-4 text-center border-b border-border/50">
                {currentClient.logo ? (
                  <img src={currentClient.logo} alt={currentClient.name} className="h-10 w-10 rounded-lg object-cover ring-2 ring-border/30" />
                ) : (
                  <div
                    className="flex h-10 w-10 items-center justify-center rounded-lg text-sm font-bold uppercase text-white shadow-md"
                    style={{ backgroundColor: currentClient.color || "var(--primary)" }}
                  >
                    {currentClient.initial}
                  </div>
                )}
                <div className="text-base font-semibold">{currentClient.name}</div>
              </div>
            )}
            <div className="divide-y divide-border/50">
              {parsedRows.map((row, index) => (
                <div
                  key={`${row.rawLine}-${index}`}
                  className={`px-6 py-3 flex items-start gap-3 hover:bg-primary/[0.1] transition-colors ${
                    row.error ? "bg-destructive/5 hover:bg-destructive/10" : ""
                  }`}
                >
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold uppercase text-primary px-2 py-1 bg-primary/10 rounded-lg">
                        {formatTypeLabel(row.type ?? row.typeLabel)}
                      </span>
                      {!row.error && (
                        <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">Listo</span>
                      )}
                    </div>
                    <p className="text-sm font-semibold text-foreground truncate">{capitalizeFirst(row.title) ?? "-"}</p>
                    <p className="text-xs text-muted-foreground">
                      {row.scheduledAt
                        ? formatBulkTaskDate(row.scheduledAt)
                        : "-"}
                    </p>
                  </div>
                  {row.error && (
                    <div className="flex-shrink-0 text-right">
                      <p className="text-xs font-medium text-destructive max-w-[100px]">{row.error}</p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  if (isDialog) {
    return body;
  }

  return (
    <div className="rounded-lg border border-border bg-gradient-to-br from-background to-background/50 p-6 space-y-4">
      {shouldShowHeader && (
        <div className="space-y-1.5">
          <h3 className="text-2xl font-bold">Crear tareas en lote</h3>
          <p className="text-sm text-muted-foreground">Pega un listado de tareas para crear múltiples tareas a la vez</p>
        </div>
      )}
      {body}
    </div>
  );
}
