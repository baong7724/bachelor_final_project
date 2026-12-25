"use client";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { Toaster } from "sonner";

export function Providers({ children }: { children: React.ReactNode }) {
  const [qc] = useState(
    () =>
      new QueryClient({
        // Data seen in the last 30 s is shown without asking again (pages and widgets share one entry per
        // request); unused entries stay 10 minutes, so going back to a page draws it at once and refreshes quietly.
        defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1, staleTime: 30_000, gcTime: 10 * 60_000 } },
      }),
  );
  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} disableTransitionOnChange>
      <QueryClientProvider client={qc}>
        {children}
        <Toaster position="top-right" richColors closeButton toastOptions={{ style: { fontFamily: "var(--font-sans)" } }} />
      </QueryClientProvider>
    </ThemeProvider>
  );
}
