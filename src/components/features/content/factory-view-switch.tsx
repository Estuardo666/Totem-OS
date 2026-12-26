"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Segmented } from "@/components/ui/segmented";
import { FACTORY_VIEW_LABELS, type FactoryView } from "@/lib/content-factory";

/** Cambia de vista por URL (`?vista=`): se puede compartir y volver atrás. */
export function FactoryViewSwitch({ view, available }: { view: FactoryView; available: FactoryView[] }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [selected, setSelected] = useOptimistic(view);

  if (available.length < 2) return null;

  const change = (next: FactoryView) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next === available[0]) params.delete("vista");
    else params.set("vista", next);
    const query = params.toString();
    startTransition(() => {
      setSelected(next);
      router.push(query ? `/content/dashboard?${query}` : "/content/dashboard", { scroll: false });
    });
  };

  return (
    <div aria-busy={isPending}>
      <Segmented
        label="Vista del dashboard"
        value={selected}
        onChange={change}
        options={available.map((value) => ({ value, label: FACTORY_VIEW_LABELS[value] }))}
      />
    </div>
  );
}
