import Link from "next/link";
import { Plus, Video } from "lucide-react";
import { Suspense } from "react";
import { resolveRoleCode } from "@/lib/roles";
import { auth } from "@/auth";
import { getTasks } from "@/actions/content-actions";
import { getContentMonthlyStrategies } from "@/actions/content-strategy-actions";
import { getClientOptions } from "@/actions/client-actions";
import { getUsers } from "@/actions/user.actions";
import { getShootings } from "@/actions/shooting-actions";
import { Button } from "@/components/ui/button";
import { ContentFactoryWrapper } from "@/components/features/content/content-factory-wrapper";
import { BulkTaskDialog } from "@/components/features/content/bulk-task-dialog";
import { CardSkeleton } from "@/components/ui/skeletons-composite";
import { AppPageHeader } from "@/components/shared/app-page-header";

// La cabecera y el tablero comparten una sola consulta de clientes.
type ClientsPromise = ReturnType<typeof getClientOptions>;

// Streamed: renders BulkTaskDialog in the header once clients load
async function BulkTaskDialogServer({ clientsPromise, shouldOpenBulkDialog }: { clientsPromise: ClientsPromise; shouldOpenBulkDialog: boolean }) {
  const clientsResult = await clientsPromise;
  const clients = clientsResult.success ? (clientsResult.data ?? []) : [];
  return (
    <BulkTaskDialog
      clients={clients}
      defaultOpen={shouldOpenBulkDialog}
      label="Crear en lote"
      buttonVariant="outline"
      buttonSize="sm"
      className="rounded-full border-primary text-primary px-2 sm:px-4"
    />
  );
}

// Streamed: fetches all board data and renders the full kanban
async function ContentBody({ clientsPromise }: { clientsPromise: ClientsPromise }) {
  const [tasksResult, clientsResult, usersResult, shootingsResult, strategiesResult] = await Promise.all([
    getTasks(),
    clientsPromise,
    getUsers(),
    getShootings(),
    getContentMonthlyStrategies(),
  ]);

  if (!tasksResult.success || !tasksResult.data) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="rounded-2xl border bg-card p-8">
          <p className="text-destructive text-center font-medium">
            {tasksResult.error || "Error al cargar las tareas"}
          </p>
        </div>
      </div>
    );
  }

  const tasks = tasksResult.data;
  const clients = clientsResult.success ? (clientsResult.data ?? []) : [];
  const users = usersResult.success ? (usersResult.data ?? []) : [];
  const shootings = shootingsResult.success ? (shootingsResult.data ?? []).map((shoot) => ({
    id: shoot.id,
    title: shoot.title,
    startTime: shoot.startTime,
    endTime: shoot.endTime,
    status: shoot.status,
    clientId: shoot.clientId,
    client: {
      id: shoot.client.id,
      name: shoot.client.name,
      logo: shoot.client.logo,
      color: shoot.client.color,
    },
  })) : [];
  const strategies = strategiesResult.success ? (strategiesResult.data ?? []) : [];

  return <ContentFactoryWrapper tasks={tasks} clients={clients} users={users} shootings={shootings} strategies={strategies} />;
}

export default async function ContentPage({
  searchParams,
}: {
  searchParams: Promise<{ bulk?: string | string[] }>;
}) {
  const [resolvedSearchParams, session] = await Promise.all([searchParams, auth()]);
  const isAdmin = resolveRoleCode(session?.user) === "ADMIN";

  const bulkParam = Array.isArray(resolvedSearchParams?.bulk)
    ? resolvedSearchParams?.bulk[0]
    : resolvedSearchParams?.bulk;
  const shouldOpenBulkDialog = bulkParam === "1" || bulkParam === "true";
  const clientsPromise = getClientOptions();

  return (
    <div className="min-h-screen bg-muted/30">
      {/* Header renders immediately — h1 is the LCP element */}
      <AppPageHeader
        title="Content Factory"
        description="Visualiza y gestiona todas tus tareas de contenido"
        maxWidth="max-w-none"
        actions={
          <>
            <Button asChild variant="outline" size="sm" className="rounded-full px-2 sm:px-4">
                <Link href="/content/shoots">
                  <Video className="h-3.5 w-3.5 sm:mr-1.5" />
                  <span className="hidden sm:inline">Plan de Rodaje</span>
                  <span className="sm:hidden text-xs">Rodajes</span>
                </Link>
              </Button>
              {/* BulkTaskDialog streams in after the client list resolves */}
              {isAdmin && <Suspense fallback={<div className="h-8 w-24 rounded-full bg-muted/50 animate-pulse sm:w-28" />}>
                <BulkTaskDialogServer clientsPromise={clientsPromise} shouldOpenBulkDialog={shouldOpenBulkDialog} />
              </Suspense>}
              {isAdmin && <Button asChild size="sm" className="rounded-full px-2 sm:px-4">
                <Link href="/content/new">
                  <Plus className="h-3.5 w-3.5 sm:mr-1.5" />
                  <span className="hidden sm:inline">Nueva Tarea</span>
                  <span className="sm:hidden text-xs">Nueva</span>
                </Link>
              </Button>}
          </>
        }
      />

      {/* Board streams in after all DB queries complete */}
      <div className="w-full">
        <Suspense fallback={<div className="p-6"><CardSkeleton /></div>}>
          <ContentBody clientsPromise={clientsPromise} />
        </Suspense>
      </div>
    </div>
  );
}
