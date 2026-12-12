import type { Pool } from "pg";
import type { SendMail } from "./mail.js";

// The switch commits the notice before delivery. Lease it so another worker can retry after an outage.
export class EmailChangeNotices {
  constructor(private readonly pool: Pool, private readonly send: SendMail) {}

  async deliver(id?: string) {
    try {
      const { rows: [notice] } = await this.pool.query<{ notice_id: string; recipient: string; subject: string; body: string }>(`
        UPDATE email_change_notices SET next_attempt = now() + interval '1 minute'
        WHERE notice_id = (
          SELECT notice_id FROM email_change_notices WHERE next_attempt <= now() AND ($1::uuid IS NULL OR notice_id = $1)
          ORDER BY next_attempt LIMIT 1 FOR UPDATE SKIP LOCKED
        ) RETURNING notice_id, recipient, subject, body
      `, [id]);
      if (!notice) return;
      await this.send({ to: notice.recipient, subject: notice.subject, text: notice.body });
      await this.pool.query("DELETE FROM email_change_notices WHERE notice_id = $1", [notice.notice_id]);
    } catch {
      console.error("Email change notification delivery will be retried.");
    }
  }
}
