import { eq } from "drizzle-orm";
import { db } from "../../db";
import { auditLogs, users } from "../../db/schema";
import { AppError } from "../../lib/errors";
import { formatNaira } from "../../lib/money";
import { notify } from "../../lib/notify";
import { dojah } from "../../integrations/dojah";
import { VERIFIED_PAYOUT_LIMIT_PER_RUN } from "../splits/splits.engine";
import type { VerifyKycInput } from "./kyc.schemas";

function tierFor(kycStatus: string) {
  return kycStatus === "verified"
    ? { tier: "tier_1", payouts: true, payoutLimitPerSplit: formatNaira(VERIFIED_PAYOUT_LIMIT_PER_RUN) }
    : { tier: "tier_0", payouts: false, payoutLimitPerSplit: formatNaira(0) };
}

export async function getKycStatus(userId: string) {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
  return { kycStatus: user.kycStatus, ...tierFor(user.kycStatus) };
}

export async function verifyIdentity(userId: string, input: VerifyKycInput) {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
  if (user.kycStatus === "verified") throw new AppError(409, "ALREADY_VERIFIED", "Your identity is already verified");

  // Accept images sent with or without the "data:image/jpeg;base64," prefix
  const selfie = input.selfieImage.replace(/^data:image\/\w+;base64,/, "");

  await db.update(users).set({ kycStatus: "pending" }).where(eq(users.id, userId));

  let livenessPassed: boolean;
  let faceMatched: boolean;
  let confidence: number | null;
  try {
    const liveness = await dojah.livenessCheck(selfie);
    const idCheck = await dojah.verifyIdWithSelfie(input.idType, input.idNumber, selfie);
    livenessPassed = liveness.liveness?.liveness_check === true;
    faceMatched = idCheck.selfie_verification?.match === true;
    confidence = idCheck.selfie_verification?.confidence_value ?? null;
  } catch (err) {
    // Provider problem: put the previous status back so the user can retry
    await db.update(users).set({ kycStatus: user.kycStatus }).where(eq(users.id, userId));
    throw err;
  }

  const verified = livenessPassed && faceMatched;
  const status = verified ? "verified" : "failed";

  await db.transaction(async (tx) => {
    await tx.update(users).set({ kycStatus: status }).where(eq(users.id, userId));
    // Personal data minimised: no selfie, no full ID number
    await tx.insert(auditLogs).values({
      userId,
      action: `kyc.${status}`,
      metadata: { idType: input.idType, idLast4: input.idNumber.slice(-4), livenessPassed, faceMatched, confidence },
    });
  });

  await notify(userId, "kyc.result", verified
    ? "Identity verified: payouts to beneficiaries are now enabled"
    : `Identity verification failed (${!livenessPassed ? "liveness check" : "selfie did not match ID photo"}). You can try again.`);

  return {
    kycStatus: status,
    checks: { liveness: livenessPassed, faceMatch: faceMatched, confidence },
    ...tierFor(status),
  };
}
