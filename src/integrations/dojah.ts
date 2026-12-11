import { env } from "../config/env";
import { AppError } from "../lib/errors";

async function post<T>(path: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${env.DOJAH_BASE_URL}${path}`, {
      method: "POST",
      headers: { AppId: env.DOJAH_APP_ID, Authorization: env.DOJAH_SECRET_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new AppError(502, "KYC_PROVIDER_UNAVAILABLE", "Verification provider is unavailable, please retry");
  }

  const json = (await res.json().catch(() => null)) as { entity?: T; error?: string } | null;
  if (res.ok && json?.entity) return json.entity;

  if (res.status === 401) {
    console.error("Dojah rejected our credentials: check DOJAH_APP_ID / DOJAH_SECRET_KEY");
    throw new AppError(502, "KYC_PROVIDER_UNAVAILABLE", "Verification provider is unavailable, please retry");
  }
  if (res.status >= 400 && res.status < 500) {
    throw new AppError(422, "KYC_REJECTED", json?.error ?? "Verification could not be completed");
  }
  throw new AppError(502, "KYC_PROVIDER_UNAVAILABLE", "Verification provider is unavailable, please retry");
}

export const dojah = {
  livenessCheck: (image: string) =>
    post<{ liveness?: { liveness_check?: boolean; liveness_probability?: number } }>("/api/v1/ml/liveness", { image }),

  verifyIdWithSelfie: (idType: "nin" | "bvn", idNumber: string, selfieImage: string) =>
    post<{ selfie_verification?: { match?: boolean; confidence_value?: number } }>(
      `/api/v1/kyc/${idType}/verify`,
      { [idType]: idNumber, selfie_image: selfieImage },
    ),
};
