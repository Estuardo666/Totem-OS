"use client";

import { useCallback, useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useForm, type Control } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useSession } from "next-auth/react";
import { Loader2, Plus } from "lucide-react";
import {
  createExpenseSchema,
  createTransactionSchema,
  type CreateExpenseInput,
  type CreateTransactionInput,
} from "@/schemas/finance";
import { getClients } from "@/actions/client-actions";
import { useDebounce } from "@/hooks/use-debounce";
import { getUsers } from "@/actions/user.actions";
import { createExpense, createTransaction } from "@/actions/finance-actions";
import type {
  OfflineClientOption,
  OfflineUserOption,
} from "@/lib/finance-offline-types";
import {
  buildFinanceOfflineQueueId,
  cacheFinanceClients,
  cacheFinanceUsers,
  enqueueFinanceAction,
  getCachedFinanceClients,
  getCachedFinanceUsers,
} from "@/lib/finance-offline-store";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  ExpenseFormFields,
  detectExpenseCategory,
  todayExpenseDate,
  type ExpenseFieldValues,
} from "./expense-form-fields";

const INCOME_OTHER_OPTION = "__OTHER__";

interface TransactionDialogProps {
  children?: React.ReactNode;
  defaultTab?: "income" | "expense" | "honorarios";
  isAdminOverride?: boolean;
  /** Control externo opcional. Sin él, el diálogo sigue manejando su estado. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

// Función helper para obtener la fecha actual en zona horaria de Ecuador (America/Guayaquil)
const getCurrentDateInEcuador = (): Date => {
  const now = new Date();
  // Obtener la fecha actual en zona horaria de Ecuador (UTC-5)
  const ecuadorTime = new Date(now.toLocaleString("en-US", { timeZone: "America/Guayaquil" }));
  // Resetear la hora a medianoche para evitar confusiones con UTC
  ecuadorTime.setHours(0, 0, 0, 0);
  return ecuadorTime;
};

// Mes en curso en Ecuador (YYYY-MM)
const getCurrentMonthInEcuador = (): string => {
  const date = getCurrentDateInEcuador();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};

const formatDateValue = (value?: Date | string) => {
  if (!value) return "";
  if (typeof value === "string") return value.split("T")[0];
  
  const date = new Date(value);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const formatDateNatural = (value?: Date | string) => {
  if (!value) return "";
  const date = typeof value === "string" ? new Date(value) : new Date(value);
  try {
    return new Intl.DateTimeFormat("es-ES", {
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(date);
  } catch (e) {
    return date.toLocaleDateString("es-ES");
  }
};

// "2026-09" -> "septiembre de 2026"
const formatMonthNatural = (value?: string) => {
  if (!value || !/^\d{4}-\d{2}$/.test(value)) return "";
  const [y, m] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric" }).format(new Date(y, m - 1, 1));
};

// Parse a date-only input (YYYY-MM-DD) into a local Date at midnight
const parseDateFromInput = (value?: string) => {
  if (!value) return undefined;
  const parts = value.split("-");
  if (parts.length !== 3) return undefined;
  const [y, m, d] = parts.map((p) => parseInt(p, 10));
  if (Number.isNaN(y) || Number.isNaN(m) || Number.isNaN(d)) return undefined;
  return new Date(y, m - 1, d);
};

const normalizeDecimalInputValue = (value: string) =>
  value.replace(/,/g, ".").replace(/[^\d.]/g, "").replace(/\.(?=.*\.)/g, "");

const parseDecimalInputValue = (value: string) => {
  const normalizedValue = normalizeDecimalInputValue(value);
  const parsedValue = parseFloat(normalizedValue);

  return Number.isFinite(parsedValue) ? parsedValue : 0;
};

export function TransactionDialog({
  children,
  defaultTab,
  isAdminOverride,
  open: controlledOpen,
  onOpenChange,
}: TransactionDialogProps) {
  const router = useRouter();
  const { toast } = useToast();
  const { data: session } = useSession();
  const userRole = session?.user?.role;
  const isAdmin = isAdminOverride ?? userRole === "ADMIN";
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange]
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [clients, setClients] = useState<OfflineClientOption[]>([]);
  const [users, setUsers] = useState<OfflineUserOption[]>([]);
  const [loadingClients, setLoadingClients] = useState(false);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [activeTab, setActiveTab] = useState<string>(isAdmin ? "income" : "expense");
  const [incomeClientQuery, setIncomeClientQuery] = useState("");
  const debouncedIncomeClientQuery = useDebounce(incomeClientQuery, 250);
  const [incomeAmountInput, setIncomeAmountInput] = useState<string>("");
  const [honorariosAmountInput, setHonorariosAmountInput] = useState<string>("");
  const [incomeAmountMode, setIncomeAmountMode] = useState<"100" | "50" | "other">("other");
  const [incomeOtherText, setIncomeOtherText] = useState("");
  const [incomeClientSelection, setIncomeClientSelection] = useState<string>("");
  const [incomePaidDate, setIncomePaidDate] = useState<Date>(getCurrentDateInEcuador());
  const [honorariosPaidDate, setHonorariosPaidDate] = useState<Date>(getCurrentDateInEcuador());
  const [honorariosUserIds, setHonorariosUserIds] = useState<string[]>([]);

  // Formulario de Ingreso
  const incomeForm = useForm<CreateTransactionInput>({
    resolver: zodResolver(createTransactionSchema),
    defaultValues: {
      type: "INCOME",
      amount: 0,
      status: "PAID",
      clientId: undefined,
      relatedClientId: undefined,
      description: "",
      periodMonth: getCurrentMonthInEcuador(),
    },
  });

  // Formulario de Gasto
  const expenseForm = useForm<CreateExpenseInput>({
    resolver: zodResolver(createExpenseSchema),
    defaultValues: {
      description: "",
      amount: 0,
      category: "OTROS",
      date: todayExpenseDate(),
      paidByUserId: undefined,
      paidByUserIds: [],
      clientId: undefined,
    },
  });

  // Formulario de Honorarios (solo ADMIN)
  const honorariosForm = useForm<CreateTransactionInput>({
    resolver: zodResolver(createTransactionSchema),
    defaultValues: {
      amount: 0,
      type: "HONORARIOS",
      status: "PAID",
      description: "",
      userId: undefined,
      periodMonth: getCurrentMonthInEcuador(),
    },
  });

  // Cargar clientes y usuarios cuando se abre el dialog
  useEffect(() => {
    if (open) {
      const cachedClients = getCachedFinanceClients();
      if (cachedClients.length > 0) {
        setClients(cachedClients);
      }

      const cachedUsers = getCachedFinanceUsers();
      if (cachedUsers.length > 0) {
        setUsers(cachedUsers);
      }

      const incomeAmt = incomeForm.getValues("amount");
      const honorAmt = honorariosForm.getValues("amount");

      setIncomeAmountInput(incomeAmt && incomeAmt !== 0 ? String(incomeAmt) : "");
      setHonorariosAmountInput(honorAmt && honorAmt !== 0 ? String(honorAmt) : "");

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setLoadingClients(false);
        setLoadingUsers(false);
        return;
      }

      setLoadingClients(true);
      setLoadingUsers(true);
      
      Promise.all([getClients(), getUsers()])
        .then(([clientsResult, usersResult]) => {
          if (clientsResult.success && clientsResult.data) {
            const nextClients = clientsResult.data.map((client) => ({
              id: client.id,
              name: client.name,
              logo: client.logo ?? null,
              monthlyRate: client.monthlyRate ?? 0,
            }));
            setClients(nextClients);
            cacheFinanceClients(nextClients);
          }
          if (usersResult.success && usersResult.data) {
            const nextUsers = usersResult.data.map((user) => ({
              id: user.id,
              name: user.name,
              image: "image" in user ? user.image ?? null : null,
            }));
            setUsers(nextUsers);
            cacheFinanceUsers(nextUsers);
          }
        })
        .finally(() => {
          setLoadingClients(false);
          setLoadingUsers(false);
        });
    }
  // honorariosForm e incomeForm son instancias de useForm, estables durante toda
  // la vida del componente.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, expenseForm]);

  // Resetear formularios cuando se cierra el dialog
  useEffect(() => {
    if (!open) {
      incomeForm.reset({ ...incomeForm.formState.defaultValues, periodMonth: getCurrentMonthInEcuador() });
      expenseForm.reset();
      honorariosForm.reset({ ...honorariosForm.formState.defaultValues, periodMonth: getCurrentMonthInEcuador() });
      setIncomeClientQuery("");
      setIncomeAmountInput("");
      setHonorariosAmountInput("");
      setIncomeOtherText("");
      setIncomeClientSelection("");
      setIncomePaidDate(getCurrentDateInEcuador());
      setHonorariosPaidDate(getCurrentDateInEcuador());
      setHonorariosUserIds([]);
    }
  }, [open, incomeForm, expenseForm, honorariosForm]);

  const filteredIncomeClients = clients.filter((client) =>
    client.name
      ?.toLowerCase()
      .includes(debouncedIncomeClientQuery.trim().toLowerCase())
  );


  // Watch selected client for income form to populate percentage-based amount
  const incomeSelectedClientId = incomeForm.watch("clientId");
  const isIncomeOtherSelected = incomeClientSelection === INCOME_OTHER_OPTION;
  const incomeSelectedClient = clients.find((c) => c.id === incomeSelectedClientId);
  const incomeSelectedMonthly = incomeSelectedClient?.monthlyRate ?? 0;
  // Pago atrasado: corresponde a un mes anterior al actual. El ingreso se imputa
  // a ese mes (periodMonth) para no inflar el mes en curso.
  const incomePeriodMonth = incomeForm.watch("periodMonth");
  const incomeStatus = incomeForm.watch("status");
  const isIncomeLate = Boolean(incomePeriodMonth && incomePeriodMonth < getCurrentMonthInEcuador());
  // Honorario de un mes anterior: la caja lo cuenta el día en que se pagó, que
  // puede no ser el día en que se registra.
  const honorariosPeriodMonth = honorariosForm.watch("periodMonth");
  const isHonorariosLate = Boolean(honorariosPeriodMonth && honorariosPeriodMonth < getCurrentMonthInEcuador());

  useEffect(() => {
    const currentClientId = incomeForm.getValues("clientId");
    if (currentClientId) {
      setIncomeClientSelection(currentClientId);
      return;
    }

    if (!isIncomeOtherSelected) {
      setIncomeClientSelection("");
    }
  }, [incomeForm, isIncomeOtherSelected]);

  useEffect(() => {
    if (!incomeSelectedClientId || isIncomeOtherSelected) {
      if (incomeAmountMode !== "other") {
        setIncomeAmountMode("other");
      }
      return;
    }
    const client = clients.find((c) => c.id === incomeSelectedClientId);
    const monthly = client?.monthlyRate ?? 0;

    if (incomeAmountMode === "100") {
      const val = monthly;
      setIncomeAmountInput(val ? String(val) : "");
      incomeForm.setValue("amount", Number(val || 0));
    } else if (incomeAmountMode === "50") {
      const val = monthly ? monthly / 2 : 0;
      setIncomeAmountInput(val ? String(val) : "");
      incomeForm.setValue("amount", Number(val || 0));
    } else if (incomeAmountMode === "other") {
      // leave input as-is but if it's empty, clear form amount
      if (!incomeAmountInput) incomeForm.setValue("amount", Number(0));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomeSelectedClientId, incomeAmountMode, clients, isIncomeOtherSelected]);

  // Handler para auto-detectar categoría cuando se sale del campo de descripción
  const handleExpenseDescriptionBlur = (descriptionValue: string) => {
    if (descriptionValue && descriptionValue.trim()) {
      expenseForm.setValue("category", detectExpenseCategory(descriptionValue));
    }
  };

  const onIncomeSubmit = async (data: CreateTransactionInput) => {
    setIsSubmitting(true);

    try {
      if (isIncomeOtherSelected && !incomeOtherText.trim()) {
        toast({
          variant: "destructive",
          title: "Texto requerido",
          description: "Debes ingresar el nombre del cliente extra, persona o trabajo.",
        });
        return;
      }

      const baseDescription = isIncomeOtherSelected
        ? incomeOtherText.trim()
        : incomeSelectedClient?.name || "Ingreso";
      const isLate = Boolean(data.periodMonth && data.periodMonth < getCurrentMonthInEcuador());
      const lateNote = !isLate
        ? ""
        : data.status === "PAID"
          ? ` · Atrasado, cobrado el ${formatDateNatural(incomePaidDate)}`
          : " · Atrasado";

      const payload: CreateTransactionInput = {
        ...data,
        type: "INCOME",
        description: `${baseDescription}${lateNote}`,
        paidAt: isLate && data.status === "PAID" ? formatDateValue(incomePaidDate) : undefined,
        clientId:
          isIncomeOtherSelected || !data.clientId ? undefined : data.clientId,
        relatedClientId:
          isIncomeOtherSelected || !data.clientId ? undefined : data.clientId,
      };

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        enqueueFinanceAction({
          id: buildFinanceOfflineQueueId("income"),
          kind: "CREATE_TRANSACTION",
          createdAt: new Date().toISOString(),
          payload,
        });

        toast({
          title: "Ingreso guardado offline",
          description: "Se sincronizará automáticamente cuando vuelva la conexión.",
        });
        setOpen(false);
        return;
      }

      const result = await createTransaction(payload);

      if (result.success) {
        toast({
          title: "Ingreso creado",
          description: "El ingreso se ha registrado correctamente.",
        });
        router.refresh();
        setOpen(false);
      } else {
        toast({
          variant: "destructive",
          title: "Error al crear ingreso",
          description: result.error || "Ocurrió un error inesperado",
        });
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error al crear ingreso",
        description:
          error instanceof Error
            ? error.message
            : "Ocurrió un error inesperado",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const onExpenseSubmit = async (data: CreateExpenseInput) => {
    setIsSubmitting(true);

    try {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        enqueueFinanceAction({
          id: buildFinanceOfflineQueueId("expense"),
          kind: "CREATE_EXPENSE",
          createdAt: new Date().toISOString(),
          payload: data,
        });

        toast({
          title: "Gasto guardado offline",
          description: "Se sincronizará automáticamente cuando vuelva la conexión.",
        });
        setOpen(false);
        return;
      }

      const result = await createExpense(data);

      if (result.success) {
        toast({
          title: "Gasto creado",
          description: "El gasto se ha registrado correctamente.",
        });
        router.refresh();
        setOpen(false);
      } else {
        toast({
          variant: "destructive",
          title: "Error al crear gasto",
          description: result.error || "Ocurrió un error inesperado",
        });
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error al crear gasto",
        description:
          error instanceof Error
            ? error.message
            : "Ocurrió un error inesperado",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const onHonorariosSubmit = async (data: CreateTransactionInput) => {
    setIsSubmitting(true);

    try {
      if (honorariosUserIds.length === 0) {
        toast({
          variant: "destructive",
          title: "Selecciona usuarios",
          description: "Debes seleccionar al menos un usuario para registrar honorarios.",
        });
        return;
      }

      const isLate = Boolean(data.periodMonth && data.periodMonth < getCurrentMonthInEcuador());
      const paidAt = isLate && data.status === "PAID" ? formatDateValue(honorariosPaidDate) : undefined;

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        honorariosUserIds.forEach((userId) => {
          enqueueFinanceAction({
            id: buildFinanceOfflineQueueId("honorarios"),
            kind: "CREATE_TRANSACTION",
            createdAt: new Date().toISOString(),
            payload: {
              ...data,
              paidAt,
              userId,
            },
          });
        });

        toast({
          title: "Honorarios guardados offline",
          description: `Se encolaron ${honorariosUserIds.length} registro(s) para sincronizar luego.`,
        });
        setOpen(false);
        return;
      }

      const results = await Promise.all(
        honorariosUserIds.map((userId) =>
          createTransaction({
            ...data,
            paidAt,
            userId,
          })
        )
      );

      const hasError = results.some((result) => !result.success);
      if (!hasError) {
        toast({
          title: "Honorarios registrados",
          description: "Las transacciones de honorarios se han registrado correctamente.",
        });
        router.refresh();
        setOpen(false);
      } else {
        const firstError = results.find((result) => !result.success);
        toast({
          variant: "destructive",
          title: "Error al registrar honorarios",
          description: firstError?.error || "Ocurrió un error inesperado",
        });
      }
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Error al registrar honorarios",
        description:
          error instanceof Error
            ? error.message
            : "Ocurrió un error inesperado",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const resolvedDefaultTab = !isAdmin && defaultTab === "honorarios"
    ? "expense"
    : defaultTab ?? (isAdmin ? "income" : "expense");

  useEffect(() => {
    if (open) {
      setActiveTab(resolvedDefaultTab);
    }
  }, [open, resolvedDefaultTab]);

  // Bajo control externo y sin hijos el diálogo no dibuja disparador propio.
  const triggerContent = children ?? (isControlled ? null : (
    <Button variant="outline" className="gap-2">
      <Plus className="h-4 w-4" />
      Nueva Transacción
    </Button>
  ));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {triggerContent && (
        <DialogTrigger asChild>
          {triggerContent}
        </DialogTrigger>
      )}
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Nueva Transacción</DialogTitle>
          <DialogDescription>
            Registra un ingreso o un gasto en el sistema
          </DialogDescription>
        </DialogHeader>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className={`grid w-full ${isAdmin ? "grid-cols-3" : "grid-cols-1"}`}>
            {isAdmin && <TabsTrigger value="income" >Ingreso</TabsTrigger>}
            <TabsTrigger value="expense" >Gasto</TabsTrigger>
            {isAdmin && <TabsTrigger value="honorarios" >Honorarios</TabsTrigger>}
          </TabsList>

          {/* Tab de Ingreso - Solo visible para ADMIN */}
          {isAdmin && (
          <TabsContent value="income">
            <Form {...incomeForm}>
              <form
                onSubmit={incomeForm.handleSubmit(onIncomeSubmit)}
                className="space-y-4"
              >
                <FormField
                  control={incomeForm.control}
                  name="clientId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Cliente</FormLabel>
                      <Select
                        onValueChange={(value) => {
                          setIncomeClientSelection(value);
                          if (value === INCOME_OTHER_OPTION) {
                            field.onChange(undefined);
                            return;
                          }

                          field.onChange(value);
                        }}
                        value={incomeClientSelection}
                        disabled={isSubmitting || loadingClients}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Selecciona un cliente" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <div className="p-2">
                            <Input
                              placeholder="Buscar cliente..."
                              value={incomeClientQuery}
                              onChange={(event) => setIncomeClientQuery(event.target.value)}
                              onKeyDown={(event) => event.stopPropagation()}
                              disabled={loadingClients}
                            />
                          </div>
                          {filteredIncomeClients.length === 0 ? (
                            <div className="px-2 pb-2 text-sm text-muted-foreground">
                              Sin resultados
                            </div>
                          ) : (
                            filteredIncomeClients.map((client) => (
                              <SelectItem key={client.id} value={client.id}>
                                <div className="flex items-center gap-2">
                                  <Avatar className="h-6 w-6">
                                    <AvatarImage src={client.logo || undefined} alt={client.name} />
                                    <AvatarFallback className="text-xs">
                                      {client.name
                                        ?.split(" ")
                                        .map((n) => n[0])
                                        .join("")
                                        .toUpperCase()
                                        .slice(0, 2) || "??"}
                                    </AvatarFallback>
                                  </Avatar>
                                  <span>{client.name}</span>
                                </div>
                              </SelectItem>
                            ))
                          )}
                          <SelectItem value={INCOME_OTHER_OPTION}>Otros</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {isIncomeOtherSelected ? (
                  <div className="space-y-2">
                    <Label>Nombre del cliente extra / persona / trabajo</Label>
                    <Input
                      value={incomeOtherText}
                      onChange={(event) => setIncomeOtherText(event.target.value)}
                      placeholder="Ej: Trabajo extra de cobertura de evento"
                      disabled={isSubmitting}
                    />
                  </div>
                ) : null}

                <div className="flex items-center gap-3">
                  <span className="text-sm font-medium">Monto pagado:</span>
                  {[
                    { key: "100", label: "100%" },
                    { key: "50", label: "50%" },
                    { key: "other", label: "Otro" },
                  ].map((opt) => {
                    const isPct = opt.key === "100" || opt.key === "50";
                    const disabledPct = isPct && (!incomeSelectedClient || (incomeSelectedMonthly ?? 0) <= 0);
                    const title = disabledPct
                      ? !incomeSelectedClient
                        ? "Selecciona un cliente con tarifa mensual"
                        : "El cliente no tiene tarifa mensual"
                      : `Rellenar ${opt.label}`;

                    return (
                      <button
                        key={opt.key}
                        type="button"
                        disabled={disabledPct}
                        title={title}
                        onClick={() => {
                          if (disabledPct) return;
                          setIncomeAmountMode(opt.key as any);
                          if (opt.key === "other") {
                            setIncomeAmountInput("");
                            incomeForm.setValue("amount", Number(0));
                          }
                        }}
                        className={`rounded-full px-3 py-1 text-sm border transition ${
                          incomeAmountMode === opt.key
                            ? "bg-primary/10 border-primary text-primary dark:bg-foreground/10 dark:border-foreground/50 dark:text-foreground"
                            : "border-muted-foreground/20 text-muted-foreground"
                        } ${disabledPct ? "opacity-50 cursor-not-allowed" : ""}`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-[2fr_3fr] gap-4">
                  <FormField
                    control={incomeForm.control}
                    name="amount"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Monto ($)</FormLabel>
                        <FormControl>
                          <Input
                            type="text"
                            placeholder="0.00"
                            className="text-2xl font-bold"
                            inputMode="decimal"
                            pattern="[0-9]*[.,]?[0-9]*"
                            value={incomeAmountInput}
                            onChange={(e) => setIncomeAmountInput(normalizeDecimalInputValue(e.target.value))}
                            onBlur={(e) => {
                              field.onBlur();
                              if (e.target.value === "") {
                                field.onChange(undefined);
                              } else {
                                const normalizedValue = normalizeDecimalInputValue(e.target.value);
                                setIncomeAmountInput(normalizedValue);
                                field.onChange(parseDecimalInputValue(normalizedValue));
                              }
                            }}
                            onFocus={() => {
                              // allow clearing the 0 on focus
                              if (field.value === 0) {
                                setIncomeAmountInput("");
                              }
                            }}
                            disabled={isSubmitting}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={incomeForm.control}
                    name="status"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Estado</FormLabel>
                        <FormControl>
                          <div className="flex gap-2">
                            {[
                              { value: "PAID", label: "Pagada" },
                              { value: "PENDING", label: "Pendiente" },
                            ].map((option) => (
                              <label
                                key={option.value}
                                className={`flex items-center gap-2 rounded-full border px-3 py-2 text-sm transition-colors ${
                                  field.value === option.value
                                    ? option.value === "PAID"
                                      ? "border-emerald-500/60 bg-emerald-500/10 text-emerald-600"
                                      : "border-amber-500/70 bg-amber-500/15 text-amber-700"
                                    : "border-muted-foreground/20 text-muted-foreground"
                                }`}
                              >
                                <input
                                  type="radio"
                                  name={field.name}
                                  value={option.value}
                                  checked={field.value === option.value}
                                  onChange={() => field.onChange(option.value)}
                                  disabled={isSubmitting}
                                  className="h-4 w-4"
                                />
                                <span>{option.label}</span>
                              </label>
                            ))}
                          </div>
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <div className="space-y-4">
                  <FormField
                    control={incomeForm.control}
                    name="periodMonth"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Corresponde a</FormLabel>
                        <FormControl>
                          <Input
                            type="month"
                            {...field}
                            value={field.value ?? ""}
                            max={getCurrentMonthInEcuador()}
                            disabled={isSubmitting}
                          />
                        </FormControl>
                        <div className="text-sm text-muted-foreground mt-1">
                          {isIncomeLate
                            ? `Pago atrasado: cuenta en los ingresos de ${formatMonthNatural(incomePeriodMonth)}, no en los del mes actual.`
                            : "Cuenta en los ingresos del mes actual."}
                        </div>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {isIncomeLate && incomeStatus === "PAID" ? (
                    <FormItem>
                      <FormLabel>Fecha de cobro</FormLabel>
                      <FormControl>
                        <Input
                          type="date"
                          value={formatDateValue(incomePaidDate)}
                          max={formatDateValue(getCurrentDateInEcuador())}
                          onChange={(e) => {
                            setIncomePaidDate(
                              (e.target.value ? parseDateFromInput(e.target.value) : undefined) ?? getCurrentDateInEcuador()
                            );
                          }}
                          disabled={isSubmitting}
                        />
                      </FormControl>
                      <div className="text-sm text-muted-foreground mt-1">
                        {`Se guardará como "Atrasado, cobrado el ${formatDateNatural(incomePaidDate)}".`}
                      </div>
                    </FormItem>
                  ) : null}
                </div>

                <div className="flex gap-4 pt-4">
                  <Button
                    type="submit"
                    disabled={isSubmitting}
                    className="flex-1"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Guardando...
                      </>
                    ) : (
                      "Guardar Ingreso"
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setOpen(false)}
                    disabled={isSubmitting}
                  >
                    Cancelar
                  </Button>
                </div>
              </form>
            </Form>
          </TabsContent>
          )}

          {/* Tab de Gasto */}
          <TabsContent value="expense">
            <Form {...expenseForm}>
              <form
                onSubmit={expenseForm.handleSubmit(onExpenseSubmit)}
                className="space-y-4"
              >
                <ExpenseFormFields
                  control={expenseForm.control as unknown as Control<ExpenseFieldValues>}
                  users={users}
                  clients={clients}
                  disabled={isSubmitting}
                  loadingUsers={loadingUsers}
                  loadingClients={loadingClients}
                  onDescriptionBlur={handleExpenseDescriptionBlur}
                />

                <div className="flex gap-4 pt-4">
                  <Button
                    type="submit"
                    disabled={isSubmitting}
                    className="flex-1"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Guardando...
                      </>
                    ) : (
                      "Guardar Gasto"
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setOpen(false)}
                    disabled={isSubmitting}
                  >
                    Cancelar
                  </Button>
                </div>
              </form>
            </Form>
          </TabsContent>

          {/* Tab de Honorarios (solo ADMIN) */}
          {isAdmin && (
            <TabsContent value="honorarios">
              <Form {...honorariosForm}>
                <form
                  onSubmit={honorariosForm.handleSubmit(onHonorariosSubmit)}
                  className="space-y-4"
                >
                  <FormItem>
                    <div className="space-y-3">
                      <FormLabel>Usuarios</FormLabel>
                      <p className="text-sm text-muted-foreground">
                        Selecciona uno o más usuarios para registrar honorarios.
                      </p>
                      <div className="grid grid-cols-2 gap-3">
                        {users.map((user) => {
                          const firstName = user.name?.split(" ")[0] || user.name;
                          const initials = user.name
                            ?.split(" ")
                            .map((n) => n[0])
                            .join("")
                            .toUpperCase()
                            .slice(0, 2) || "??";

                          const checked = honorariosUserIds.includes(user.id);

                          return (
                            <div key={user.id} className="flex items-center space-x-2">
                              <Checkbox
                                id={`honorarios-user-${user.id}`}
                                checked={checked}
                                onCheckedChange={(value) => {
                                  if (value) {
                                    setHonorariosUserIds((prev) => [...prev, user.id]);
                                  } else {
                                    setHonorariosUserIds((prev) => prev.filter((id) => id !== user.id));
                                  }
                                }}
                                disabled={isSubmitting || loadingUsers}
                              />
                              <Label
                                htmlFor={`honorarios-user-${user.id}`}
                                className="flex items-center gap-2 cursor-pointer flex-1"
                              >
                                <Avatar className="h-8 w-8">
                                  <AvatarImage src={user.image || undefined} alt={firstName || "Usuario"} />
                                  <AvatarFallback className="text-xs">{initials}</AvatarFallback>
                                </Avatar>
                                <span className="text-sm font-normal truncate">{firstName}</span>
                              </Label>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </FormItem>

                  <FormField
                    control={honorariosForm.control}
                    name="amount"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Monto ($)</FormLabel>
                        <FormControl>
                          <Input
                            type="text"
                            placeholder="0.00"
                            inputMode="decimal"
                            pattern="[0-9]*[.,]?[0-9]*"
                            className="text-2xl font-bold"
                            value={honorariosAmountInput}
                            onChange={(e) => setHonorariosAmountInput(normalizeDecimalInputValue(e.target.value))}
                            onBlur={(e) => {
                              field.onBlur();
                              if (e.target.value === "") {
                                field.onChange(undefined);
                              } else {
                                const normalizedValue = normalizeDecimalInputValue(e.target.value);
                                setHonorariosAmountInput(normalizedValue);
                                field.onChange(parseDecimalInputValue(normalizedValue));
                              }
                            }}
                            onFocus={() => {
                              if (field.value === 0) {
                                setHonorariosAmountInput("");
                              }
                            }}
                            disabled={isSubmitting}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={honorariosForm.control}
                    name="periodMonth"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Mes correspondiente</FormLabel>
                        <FormControl>
                          <Input
                            type="month"
                            {...field}
                            value={field.value ?? ""}
                            max={getCurrentMonthInEcuador()}
                            disabled={isSubmitting}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {isHonorariosLate ? (
                    <FormItem>
                      <FormLabel htmlFor="honorarios-paid-date">Fecha de pago</FormLabel>
                      <Input
                        id="honorarios-paid-date"
                        type="date"
                        value={formatDateValue(honorariosPaidDate)}
                        max={formatDateValue(getCurrentDateInEcuador())}
                        onChange={(e) => {
                          setHonorariosPaidDate(
                            (e.target.value ? parseDateFromInput(e.target.value) : undefined) ?? getCurrentDateInEcuador()
                          );
                        }}
                        disabled={isSubmitting}
                      />
                      <div className="text-sm text-muted-foreground mt-1">
                        {`Sale de la caja el ${formatDateNatural(honorariosPaidDate)}.`}
                      </div>
                    </FormItem>
                  ) : null}

                  <FormField
                    control={honorariosForm.control}
                    name="description"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Descripción (Opcional)</FormLabel>
                        <FormControl>
                          <Input
                            placeholder="Ej: Pago de honorarios mensual"
                            {...field}
                            disabled={isSubmitting}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <div className="flex gap-4 pt-4">
                    <Button
                      type="submit"
                      disabled={isSubmitting}
                      className="flex-1"
                    >
                      {isSubmitting ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Guardando...
                        </>
                      ) : (
                        "Registrar Honorarios"
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setOpen(false)}
                      disabled={isSubmitting}
                    >
                      Cancelar
                    </Button>
                  </div>
                </form>
              </Form>
            </TabsContent>
          )}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}



