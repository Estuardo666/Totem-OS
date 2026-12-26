import Link from "next/link";
import type { CalendarTask, FactoryShoot } from "@/actions/dashboard-actions";
import { ClientAvatar } from "@/components/shared/client-avatar";
import { shootTime, typeLabel } from "@/lib/content-factory";
import { StageDot, stageLabel } from "./factory-stage";

const rowClass =
  "flex w-full items-center gap-3 rounded-md px-2 py-2 text-left outline-none hover:bg-primary/[0.1] focus-visible:ring-2 focus-visible:ring-ring";

interface DayTaskListProps {
  tasks: Array<Omit<CalendarTask, "date">>;
  shoots?: FactoryShoot[];
  onOpen: (taskId: string) => void;
}

/** Rodajes y piezas de un día, con el título completo. */
export function DayTaskList({ tasks, shoots = [], onOpen }: DayTaskListProps) {
  return (
    <ul className="max-h-72 space-y-0.5 overflow-y-auto">
      {shoots.map((shoot) => (
        <li key={shoot.id}>
          <Link href="/content/shoots" data-pressable="" className={rowClass}>
            <ClientAvatar {...shoot.client} size={32} />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{shoot.title}</span>
              <span className="block truncate text-xs text-muted-foreground">Rodaje a las {shootTime(shoot.startTime)} · {shoot.client.name}</span>
            </span>
          </Link>
        </li>
      ))}
      {tasks.map((task) => (
        <li key={task.id}>
          <button type="button" data-pressable="" onClick={() => onOpen(task.id)} className={rowClass}>
            <ClientAvatar {...task.client} size={32} />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{task.title}</span>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <StageDot status={task.status} />
                <span className="whitespace-nowrap">{typeLabel(task.type)}, {stageLabel(task.status).toLowerCase()}</span>
                <span className="truncate">· {task.client.name}</span>
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
