import { PageHeaderSkeleton } from "@/components/ui/skeletons-composite";
import { Skeleton } from "@/components/ui/skeleton";

/** Misma silueta que el dashboard, para que nada salte al cargar. */
export default function ContentDashboardLoading() {
  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6">
      <PageHeaderSkeleton />
      <Skeleton className="h-44 rounded-2xl" />
      <div className="grid gap-6 lg:grid-cols-3">
        <Skeleton className="h-[28rem] rounded-2xl lg:col-span-2" />
        <Skeleton className="h-72 rounded-2xl" />
      </div>
    </div>
  );
}
