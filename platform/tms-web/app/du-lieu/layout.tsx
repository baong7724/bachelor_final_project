import type { Metadata } from "next";

export const metadata: Metadata = { title: "Dữ liệu" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
