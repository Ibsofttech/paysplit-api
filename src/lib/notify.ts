import { eq } from "drizzle-orm";
import { db } from "../db";
import { auditLogs, users } from "../db/schema";
import { sendEmail } from "../integrations/email";

const SUBJECTS: Record<string, string> = {
  "split.completed": "Your salary split is complete",
  "transfer.succeeded": "Transfer completed",
  "transfer.failed": "Transfer failed: money returned to your wallet",
  "kyc.result": "Your identity verification result",
};

// 1) store the notification (GET /notifications), 2) send the transactional email
export async function notify(userId: string, type: string, message: string) {
  await db.insert(auditLogs).values({ userId, action: `notification.${type}`, metadata: { message } });

  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return;
  await sendEmail({
    to: user.email,
    subject: SUBJECTS[type] ?? "PaySplit notification",
    text: `Hi ${user.fullName},\n\n${message}\n\n- PaySplit`,
  });
}
