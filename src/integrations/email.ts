import { env } from "../config/env";

// Never throws: an email problem must not break or undo a money movement.
export async function sendEmail(input: { to: string; subject: string; text: string }): Promise<boolean> {
  if (!env.BREVO_API_KEY || !env.EMAIL_FROM) {
    console.log(`[email:not-configured] to=${input.to} subject="${input.subject}"`);
    return false;
  }
  try {
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        sender: { email: env.EMAIL_FROM, name: "PaySplit" },
        to: [{ email: input.to }],
        subject: input.subject,
        textContent: input.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      console.error("Email send failed:", res.status, await res.text().catch(() => ""));
      return false;
    }
    return true;
  } catch (err) {
    console.error("Email send failed:", err);
    return false;
  }
}
