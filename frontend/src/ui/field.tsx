import { useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "./cn.ts";

export const inputStyle =
  "h-11 w-full min-w-0 rounded-xl bg-sunken px-3.5 text-base text-ellipsis text-ink placeholder:text-muted sm:text-[0.9375rem]";

export function Field({
  label,
  hint,
  error,
  className,
  ...props
}: ComponentProps<"input"> & {
  label: string;
  hint?: ReactNode;
  error?: string | null;
}) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        className={cn(inputStyle, error && "outline-2 outline-danger")}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? id + "-note" : undefined}
        {...props}
      />
      {error ? (
        <p
          id={id + "-note"}
          role="alert"
          className="mt-1.5 text-sm text-danger"
        >
          {error}
        </p>
      ) : (
        hint && (
          <p id={id + "-note"} className="mt-1.5 text-sm text-muted">
            {hint}
          </p>
        )
      )}
    </div>
  );
}
