import { db } from "../db";
import { auditLogs } from "../db/schema";

// Stores the notification (readable via GET /notifications) and logs the email that would be sent.
// Plug an email provider in here; every caller stays unchanged.
export async function notify(userId: string, type: string, message: string) {
  await db.insert(auditLogs).values({ userId, action: `notification.${type}`, metadata: { message } });
  console.log(`[notify:email] ${type} -> user ${userId}: ${message}`);
}
