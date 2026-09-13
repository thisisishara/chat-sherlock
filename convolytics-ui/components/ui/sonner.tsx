"use client";

import { useTheme } from "next-themes";
import { Toaster as Sonner, type ToasterProps } from "sonner";

function Toaster(props: ToasterProps) {
  const { resolvedTheme } = useTheme();

  return (
    <Sonner
      theme={(resolvedTheme as ToasterProps["theme"]) ?? "system"}
      closeButton
      toastOptions={{
        classNames: {
          toast: "pr-12!",
          closeButton: "left-auto! right-3! top-1/2! translate-x-0! -translate-y-1/2!",
        },
      }}
      {...props}
    />
  );
}

export { Toaster };
