import type { ErrorRequestHandler } from "express";
import { AppError } from "../lib/errors";

// Network errors that mean "the database (or another service) can't be reached right now"
const UNAVAILABLE_CODES = new Set(["ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND", "ECONNRESET", "EAI_AGAIN"]);

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  // 1. Errors we threw on purpose (validation, not found, provider rejected...)
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }

  // 2. The client sent broken JSON
  if (err?.type === "entity.parse.failed") {
    res.status(400).json({ error: { code: "INVALID_JSON", message: "Request body is not valid JSON" } });
    return;
  }

  // 3. The body is bigger than the route allows (100kb normally, 6mb on /kyc)
  if (err?.type === "entity.too.large") {
    res.status(413).json({ error: { code: "PAYLOAD_TOO_LARGE", message: "Request body is too large" } });
    return;
  }

  // 4. A unique constraint stopped a duplicate (Postgres code 23505)
  if (err?.code === "23505" || err?.cause?.code === "23505") {
    res.status(409).json({ error: { code: "CONFLICT", message: "Resource already exists" } });
    return;
  }

  // 5. The database is unreachable: temporary, the client should retry
  const networkCode = err?.code ?? err?.cause?.code;
  if (UNAVAILABLE_CODES.has(networkCode)) {
    console.error("Dependency unreachable:", networkCode);
    res.status(503).json({ error: { code: "SERVICE_UNAVAILABLE", message: "Service temporarily unavailable, please retry" } });
    return;
  }

  // 6. Anything else is a bug: log everything, reveal nothing
  console.error(err);
  res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Something went wrong" } });
};