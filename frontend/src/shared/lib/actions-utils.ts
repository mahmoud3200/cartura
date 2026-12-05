import { z } from "zod";

import { ApiError } from "@/shared/api/server-api";
import { getActionRateLimitMetadata } from "./action-rate-limit";

import type { AuthActionState } from "../types";

export function getString(formData: FormData, key: string) {
  const value = formData.get(key);

  return typeof value === "string" ? value : "";
}

export function getOptionalString(formData: FormData, key: string) {
  const value = getString(formData, key);

  return value.length > 0 ? value : undefined;
}

export function validationFailure(error: z.ZodError): AuthActionState {
  const flattened = z.flattenError(error);
  const firstFieldError = Object.values(flattened.fieldErrors)
    .flat()
    .find((message): message is string => typeof message === "string");
  const firstFormError = flattened.formErrors.find(
    (message): message is string => typeof message === "string",
  );

  return {
    ok: false,
    message:
      firstFieldError ??
      firstFormError ??
      "Check the highlighted fields and try again.",
    fieldErrors: flattened.fieldErrors,
  };
}

export function actionFailure(error: unknown): AuthActionState {
  if (error instanceof ApiError || error instanceof Error) {
    return {
      ok: false,
      message: error.message,
      ...getActionRateLimitMetadata(error),
    };
  }

  return {
    ok: false,
    message: "Something went wrong. Try again.",
  };
}
