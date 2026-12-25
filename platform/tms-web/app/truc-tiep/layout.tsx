import type { Metadata } from "next";

export const metadata: Metadata = { title: "Trực tiếp" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
