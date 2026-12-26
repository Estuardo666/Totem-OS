import { STAGE_LABELS, stageOf, type Stage } from "@/lib/content-factory";
import { cn } from "@/lib/utils";

const STAGE_DOTS: Record<Stage, string> = {
  IDEA: "bg-muted-foreground/40",
  SCRIPT: "bg-muted-foreground",
  RECORDED: "bg-[hsl(var(--theme-peach))]",
  EDITING: "bg-[hsl(var(--theme-warning))]",
  REVIEW_CLIENT: "bg-[hsl(var(--theme-info))]",
  CLIENT_APPROVED: "bg-[hsl(var(--theme-success))]",
  PUBLISHED: "bg-[hsl(var(--theme-success)/0.4)]",
};

export function stageLabel(status: string): string {
  const stage = stageOf(status);
  return stage ? STAGE_LABELS[stage] : status;
}

/** Punto de color de la etapa. Decorativo: el nombre de la etapa va siempre en texto. */
export function StageDot({ status, className }: { status: string; className?: string }) {
  const stage = stageOf(status);
  return (
    <span
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", stage ? STAGE_DOTS[stage] : "bg-muted-foreground/40", className)}
    />
  );
}
