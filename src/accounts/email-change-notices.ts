import type { Pool } from "pg";
import { MailDeliveryError, type SendMail } from "./mail.js";

const minute = 60_000;
const hour = 60 * minute;
const delays = [minute, 5 * minute, 15 * minute, hour, 4 * hour];

function retryDelay(attempts: number, error: unknown) {
  const scheduled = delays[Math.min(attempts - 1, delays.length - 1)];
  if (!(error instanceof MailDeliveryError)) return scheduled;
  return Math.max(error.quotaExceeded ? 2 * hour : scheduled, (error.retryAfterSeconds ?? 0) * 1000);
}

type Notice = {
  notice_id: string; recipient: string; subject: string; body: string; attempts: number; created_at: Date;
};

export class EmailChangeNotices {
  constructor(private readonly pool: Pool, private readonly send: SendMail, private readonly now: () => Date) {}

  async deliver(id?: string) {
    try {
      // Lease longer than the mail timeout. Only this attempt may complete its lease.
      const { rows: [notice] } = await this.pool.query<Notice>(`
        UPDATE email_change_notices SET next_attempt = $2::timestamptz + interval '1 minute', attempts = attempts + 1
        WHERE notice_id = (
          SELECT notice_id FROM email_change_notices WHERE next_attempt <= $2 AND ($1::uuid IS NULL OR notice_id = $1)
          ORDER BY next_attempt LIMIT 1 FOR UPDATE SKIP LOCKED
        ) RETURNING notice_id, recipient, subject, body, attempts, created_at
      `, [id, this.now()]);
      if (!notice) return;
      const deadline = notice.created_at.getTime() + 48 * hour;
      const lease = [notice.notice_id, notice.attempts];
      let expired = this.now().getTime() >= deadline;
      if (!expired) {
        try {
          await this.send({ to: notice.recipient, subject: notice.subject, text: notice.body });
        } catch (error) {
          const failedAt = this.now().getTime();
          expired = failedAt >= deadline;
          if (!expired) {
            const retry = Math.min(deadline, failedAt + retryDelay(notice.attempts, error));
            await this.pool.query(`
              UPDATE email_change_notices SET next_attempt = $3 WHERE notice_id = $1 AND attempts = $2
            `, [...lease, new Date(retry)]);
            return;
          }
        }
      }
      const deleted = await this.pool.query("DELETE FROM email_change_notices WHERE notice_id = $1 AND attempts = $2", lease);
      if (expired && deleted.rowCount) console.error("Email change notice expired after 48 hours.");
    } catch {
      console.error("Email change notice processing failed.");
    }
  }
}
