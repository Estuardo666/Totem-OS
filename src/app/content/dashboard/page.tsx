import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { getClientOptions } from "@/actions/client-actions";
import { getContentDashboardData } from "@/actions/dashboard-actions";
import { getCurrentMonthTaskSummary } from "@/actions/dashboard-task-actions";
import { DashboardRefresh } from "@/components/features/content/dashboard-refresh";
import { FactoryDashboard } from "@/components/features/content/factory-dashboard";
import { FactoryViewSwitch } from "@/components/features/content/factory-view-switch";
import { QuickActions } from "@/components/features/content/QuickActions";
import { AppPageHeader } from "@/components/shared/app-page-header";
import { buildQueue, summarizeQueue } from "@/lib/content-factory";
import { resolveRoleCode } from "@/lib/roles";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const single = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function ContentDashboardPage({ searchParams }: { searchParams: SearchParams }) {
  const [session, params] = await Promise.all([auth(), searchParams]);
  if (!session?.user?.id) {
    redirect("/sign-in");
  }

  const role = resolveRoleCode(session.user) ?? "USER";
  const isAdmin = role === "ADMIN";
  const [dashboard, clientsResult, summary] = await Promise.all([
    getContentDashboardData({ view: single(params.vista), month: single(params.mes) }),
    getClientOptions(),
    // Solo la vista general, la inicial de administración, muestra el avance del mes.
    isAdmin && !["community", "editor"].includes(single(params.vista) ?? "") ? getCurrentMonthTaskSummary() : null,
  ]);

  if (!dashboard.success || !dashboard.data) {
    return (
      <div className="min-h-screen bg-muted/30">
        <AppPageHeader title="Content Factory" actions={<DashboardRefresh showStatus={false} />} />
        <div className="mx-auto max-w-7xl px-4 py-6">
          <p role="alert" className="rounded-2xl bg-card p-5 text-sm">
            No se pudo cargar el dashboard. Actualiza la página para intentarlo de nuevo.
            <span className="mt-1 block text-muted-foreground">{dashboard.error}</span>
          </p>
        </div>
      </div>
    );
  }

  const { data } = dashboard;
  const clients = clientsResult.success ? (clientsResult.data ?? []) : [];

  return (
    <div className="min-h-screen bg-muted/30">
      <AppPageHeader
        title="Content Factory"
        description={summarizeQueue(data.view, buildQueue(data.view, data.tasks, data.now), data.now)}
        actions={
          <>
            <FactoryViewSwitch view={data.view} available={data.availableViews} />
            <DashboardRefresh showStatus={false} />
            <QuickActions clients={clients} canCreate={isAdmin} />
          </>
        }
      />
      {/* Al cambiar de vista la cola empieza de nuevo en su primer grupo con trabajo. */}
      <FactoryDashboard
        key={data.view}
        data={data}
        actor={{ userId: session.user.id, role }}
        clients={clients.map(({ id, name, logo, color }) => ({ id, name, logo, color }))}
        monthSummary={summary?.success ? summary.data ?? null : null}
      />
    </div>
  );
}
