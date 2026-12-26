import Link from "next/link";
import type { ClientOption } from "@/actions/client-actions";
import { Button } from "@/components/ui/button";
import { BulkTaskDialog } from "./bulk-task-dialog";

/** Accesos de la cabecera. Crear tareas es solo de administración. */
export function QuickActions({ clients, canCreate }: { clients: ClientOption[]; canCreate: boolean }) {
  return (
    <>
      <Button asChild variant="outline" size="sm"><Link href="/content">Tablero</Link></Button>
      <Button asChild variant="outline" size="sm"><Link href="/content/shoots">Rodajes</Link></Button>
      {canCreate && (
        <>
          <BulkTaskDialog
            clients={clients.filter((client) => client.status !== "INACTIVE")}
            label="Crear en lote"
            buttonVariant="outline"
            buttonSize="sm"
          />
          <Button asChild size="sm"><Link href="/content/new">Nueva tarea</Link></Button>
        </>
      )}
    </>
  );
}
