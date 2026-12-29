"use client";

import { usePathname } from "next/navigation";
import { Sidebar } from "@/components/shared/sidebar";
import { Navbar } from "@/components/shared/navbar";
import { FloatingExpenseButton } from "@/components/features/global/floating-expense-button";
import { AssistantOrb } from "@/components/features/assistant/assistant-orb";
import { Footer } from "@/components/shared/footer";
import { NativeShellProvider } from "@/components/providers/native-shell-provider";

export function ConditionalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();

  // Rutas que NO deben tener sidebar (auth, privacy, terms)
  const isAuthRoute = pathname?.startsWith("/sign-in") || pathname?.startsWith("/sign-up");
  const isPolicyRoute = pathname?.startsWith("/privacy") || pathname?.startsWith("/terms");

  // Los informes compartidos los abre el cliente final, no la agencia: no debe
  // ver la navegación interna ni el botón flotante de gastos. Además el
  // documento tiene que imprimirse limpio.
  const isPublicReportRoute = pathname?.startsWith("/reports/share");

  // Si es ruta de auth, solo mostrar children
  if (isAuthRoute || isPublicReportRoute) {
    return <>{children}</>;
  }

  // Si es ruta de políticas, mostrar con footer pero sin sidebar
  if (isPolicyRoute) {
    return (
      <div className="flex flex-col min-h-screen bg-background">
        {children}
        <Footer />
      </div>
    );
  }

  // Para todas las demás rutas, mostrar dashboard layout con sidebar y footer
  return (
    <div className="totem-app-root flex min-h-screen flex-col bg-transparent overflow-x-hidden">
      <div className="flex flex-1 overflow-x-hidden">
        {/* Sidebar anclado, solo desktop. Ancho expandido/icono vía --sidebar-w */}
        <div className="hidden md:block fixed left-0 top-0 h-full z-30 p-2">
          <Sidebar collapsible />
        </div>

        {/* Contenido principal con margen para el sidebar */}
        <main className="flex-1 md:pl-[var(--sidebar-w,15rem)] md:transition-[padding] md:duration-380 md:ease-smooth motion-reduce:transition-none w-full overflow-x-hidden pt-[calc(4rem+var(--sat,0px))] md:pt-0">
          {/* Navbar móvil visible solo en móvil */}
          <div data-mobile-navbar data-totem-web-chrome className="md:hidden">
            <Navbar />
          </div>

          {/* Contenido de la página */}
          <div className="overflow-x-hidden px-[0.34rem] pb-24 pt-0 md:px-4 md:pb-6">
            {children}
          </div>
        </main>

        {/* Botón flotante de gastos */}
        <FloatingExpenseButton />

        {/* Orbe del asistente IA (voz / chat), encima del de gastos */}
        <AssistantOrb />
      </div>

      {/* Puente y diálogo controlado del shell nativo */}
      <NativeShellProvider />

      {/* Footer */}
      <Footer />
    </div>
  );
}
