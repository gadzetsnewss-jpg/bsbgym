"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { SidebarProvider, useSidebar } from "@/hooks/use-sidebar";
import { Sidebar } from "@/components/layout/sidebar";
import { Header } from "@/components/layout/header";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { PwaInstallPrompt } from "@/components/pwa/pwa-install-prompt";

function Shell({ children }: { children: React.ReactNode }) {
  const { collapsed } = useSidebar();

  return (
    <div className="min-h-screen">
      <Sidebar />

      <div
        className={cn(
          "flex min-h-screen flex-col transition-[padding] duration-200 print:pl-0",
          collapsed ? "lg:pl-[72px]" : "lg:pl-64",
        )}
      >
        <Header />

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 pb-24 sm:px-6 lg:px-8 lg:pb-6 print:max-w-none print:p-0">
          {children}
        </main>

        <PwaInstallPrompt />
        <MobileBottomNav />

        <footer className="border-t border-border px-4 py-4 sm:px-6 print:hidden">
          <p className="text-center text-xs text-neutral-400">
            © {new Date().getFullYear()} BSB FitForge · Cloud gym management
            platform
          </p>
        </footer>
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <SidebarProvider>
      <Shell>{children}</Shell>
    </SidebarProvider>
  );
}
