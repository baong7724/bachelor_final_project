import type { Metadata } from "next";
import Link from "next/link";
import { Compass } from "lucide-react";
import { EmptyState } from "@/lib/ui";
import { buttonClass } from "@/lib/button";

export const metadata: Metadata = { title: "Không tìm thấy trang" };

export default function NotFound() {
  return (
    <EmptyState icon={<Compass className="h-7 w-7" />} title="Không có trang này"
      hint="Đường dẫn có thể đã đổi hoặc gõ nhầm. Chọn một mục ở thanh bên, hoặc về trang tổng quan."
      action={<Link href="/" className={buttonClass({ variant: "outline" })}>Về trang tổng quan</Link>} />
  );
}
