export type SendMail = (message: { to: string; subject: string; text: string }) => Promise<void>;

export const sendTransactionalMail: SendMail = async (message) => {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.LOGIN_MAIL_FROM;
  if (!key || !from) throw new Error("Transactional email is not configured.");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...message, from }),
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error("Transactional email delivery failed.");
};
