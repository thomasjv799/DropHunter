import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "./cn.ts";

const button = cva(
  "press inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-medium whitespace-nowrap disabled:opacity-45",
  {
    variants: {
      variant: {
        primary: "bg-brand text-on-brand hover:opacity-90",
        secondary: "bg-sunken text-ink hover:opacity-80",
        ghost: "text-muted hover:bg-sunken hover:text-ink",
        danger: "text-danger hover:bg-sunken",
        destructive:
          "bg-danger text-on-danger hover:opacity-90",
      },
      size: {
        md: "h-10 px-4.5",
        lg: "h-12 px-5",
        sm: "h-8 px-3 text-sm",
        icon: "size-10",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);
export function Button({
  variant,
  size,
  className,
  type = "button",
  ...props
}: ComponentProps<"button"> & VariantProps<typeof button>) {
  return (
    <button
      type={type}
      className={cn(button({ variant, size }), className)}
      {...props}
    />
  );
}
