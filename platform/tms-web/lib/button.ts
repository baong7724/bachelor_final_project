// Button styles without "use client": server components (not-found) can style a link as a button too.
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./utils";

export const button = cva(
  "inline-flex items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed select-none",
  {
    variants: {
      variant: {
        primary: "bg-brand text-brand-fg hover:brightness-95 active:brightness-90 shadow-[var(--shadow-sm)]",
        outline: "border border-border bg-surface text-fg hover:bg-surface-2 hover:border-border-strong",
        ghost: "text-fg-muted hover:bg-surface-2 hover:text-fg",
        danger: "bg-danger text-white hover:brightness-95",
      },
      size: { sm: "h-8 px-3", md: "h-10 px-4", icon: "h-9 w-9" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);
/** Button looks for a link (navigation stays an <a>, never a <button> inside one). */
export const buttonClass = (v: VariantProps<typeof button> = {}, className?: string) => cn(button(v), className);
