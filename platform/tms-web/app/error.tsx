"use client"; // error boundaries are client components
import * as React from "react";
import { TriangleAlert } from "lucide-react";
import { EmptyState, Button } from "@/lib/ui";

/** A page that throws while rendering shows this instead of a blank screen; the sidebar stays usable. */
export default function PageError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  React.useEffect(() => { console.error(error); }, [error]);
  return (
    <EmptyState icon={<TriangleAlert className="h-7 w-7" />} title="Trang này gặp lỗi khi hiển thị"
      hint={`Các trang khác vẫn dùng được. Bấm "Tải lại phần này" để thử lại; nếu lỗi lặp lại, ghi lại mã lỗi ${error.digest ?? error.message} để kiểm tra.`}
      action={<Button variant="outline" onClick={() => retry()}>Tải lại phần này</Button>} />
  );
}
