import type { Metadata } from "next";
import "./globals.css";
import { Providers } from "@/components/Providers";
import { Shell } from "@/components/Shell";

export const metadata: Metadata = {
  // Each section names itself in the browser tab: "Trực tiếp · Dự báo điện mặt trời".
  title: { default: "Tổng quan · Dự báo điện mặt trời", template: "%s · Dự báo điện mặt trời" },
  description: "Nền tảng dự báo công suất & MLOps cho nhà máy điện mặt trời",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className="h-full" suppressHydrationWarning>
      <body className="min-h-full bg-bg text-fg antialiased">
        <Providers>
          <Shell>{children}</Shell>
        </Providers>
      </body>
    </html>
  );
}
