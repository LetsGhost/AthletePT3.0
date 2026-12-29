import { CircleAlert, CircleCheck, X } from "lucide-react";
import { useRef } from "react";

import { cn } from "@/lib/cn";
import { useAnimationEnd } from "@/lib/use-animation-end";

import { dismissToast as dismiss, removeToast, useToasts, type Toast } from "./toast-store";

function ToastItem({ toast }: { toast: Toast }) {
  const ref = useRef<HTMLDivElement>(null);
  useAnimationEnd(ref, toast.closing ? "closing" : null, () => removeToast(toast.id));
  const Icon = toast.variant === "success" ? CircleCheck : CircleAlert;
  return (
    <div
      ref={ref}
      role={toast.variant === "error" ? "alert" : "status"}
      className={cn(
        "bg-surface border-border pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-card border p-3 shadow-lg",
        toast.closing ? "animate-sink-out" : "animate-rise-in",
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "size-5 shrink-0",
          toast.variant === "success" ? "text-success" : "text-danger",
        )}
      />
      <p className="flex-1 text-sm">{toast.message}</p>
      <button
        type="button"
        onClick={() => dismiss(toast.id)}
        aria-label="Meldung schließen"
        className="text-muted hover:text-text rounded p-1"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export function Toaster() {
  const toasts = useToasts((state) => state.toasts);
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-2 px-4 lg:bottom-6"
    >
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
