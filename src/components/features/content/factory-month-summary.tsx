import type { CurrentMonthTaskSummary } from "@/actions/dashboard-task-actions";
import { currentPeriod, periodLabel } from "@/lib/finance-periods";

/** Avance del mes en una franja: publicadas sobre el total y su desglose por formato. */
export function FactoryMonthSummary({ summary, now }: { summary: CurrentMonthTaskSummary; now: Date }) {
  const { totalTasks, publishedTasks, reelsCount, flyerCount, publishedReelsCount, publishedFlyerCount, publishedStoryCount } = summary;
  const progress = totalTasks > 0 ? Math.min(100, (publishedTasks / totalTasks) * 100) : 0;
  const formats = [
    { label: "Reels", value: `${publishedReelsCount} de ${reelsCount}` },
    { label: "Flyers", value: `${publishedFlyerCount} de ${flyerCount}` },
    { label: "Stories", value: String(publishedStoryCount) },
  ];

  return (
    <section className="flex flex-wrap items-center gap-x-8 gap-y-3 rounded-2xl bg-card px-5 py-4" aria-label="Avance del mes">
      <div className="min-w-56 flex-1">
        <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
          <span className="font-semibold first-letter:uppercase">{periodLabel(currentPeriod(now))}</span>
          <span className="tabular-nums text-muted-foreground">{publishedTasks} publicadas de {totalTasks} tareas</span>
        </p>
        <span aria-hidden className="mt-2 block h-1.5 rounded-full bg-primary/[0.1]">
          <span className="block h-full rounded-full bg-[hsl(var(--theme-success))]" style={{ width: `${progress}%` }} />
        </span>
      </div>
      <dl className="flex gap-6">
        {formats.map(({ label, value }) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-sm font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
