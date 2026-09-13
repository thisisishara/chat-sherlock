"use client";

import { toast } from "sonner";

function errorMessage(error: unknown, fallback = "Something went wrong") {
  return error instanceof Error && error.message ? error.message : fallback;
}

export const notify = {
  success(title: string, description?: string) {
    toast.success(title, { description });
  },
  error(title: string, description?: string) {
    toast.error(title, { description });
  },
  info(title: string, description?: string) {
    toast.info(title, { description });
  },
  warning(title: string, description?: string) {
    toast.warning(title, { description });
  },
  promise<T>(
    work: Promise<T> | (() => Promise<T>),
    messages: {
      loading: string;
      success: string | ((data: T) => string);
      error?: string | ((error: unknown) => string);
    }
  ) {
    const pending = toast
      .promise(work, {
        loading: messages.loading,
        success: messages.success,
        error: messages.error ?? ((error: unknown) => errorMessage(error)),
      })
      .unwrap();
    void pending.catch(() => undefined);
    return pending;
  },
};
