import { z } from "zod";
import { AppError } from "./errors";

const uuid = z.string().uuid();

// An invalid id can never match a record, so treat it as "not found"
export function parseId(value: unknown): string {
  const result = uuid.safeParse(value);
  if (!result.success) throw new AppError(404, "NOT_FOUND", "Resource not found");
  return result.data;
}
