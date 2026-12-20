import { digest, newToken, verificationLifetime } from "../accounts/proofs.js";
import type { PoolClient } from "pg";
import { switchVerifiedEmail } from "../accounts/accounts.js";
import { sendTransactionalMail } from "../accounts/mail.js";
import { pageContext, selectLocale } from "../web/localization.js";

export type RecoveryCommand =
  | { action: "defer" | "deny"; target: string; assessment: string }
  | { action: "establish"; target: string; account: string; assessment: string }
  | { action: "resolve"; target: string };

export async function reviewRecovery(db: PoolClient, command: RecoveryCommand) {
  const { rows: [review] } = await db.query(`SELECT account_id, contact_email, status, assessed_version, mailbox_verified FROM account_recovery_cases WHERE case_id = $1 FOR UPDATE`, [command.target]);
  if (!review || !["open", "awaiting-mailbox", "unresolved"].includes(review.status)) return "refused";
  if (command.action === "defer" || command.action === "deny") {
    const status = command.action === "defer" ? "unresolved" : "denied";
    await db.query(`UPDATE account_recovery_cases SET status = $2, mailbox_proof_hash = NULL,
      proof_expires_at = NULL, mailbox_verified = false, assessed_version = NULL WHERE case_id = $1`, [command.target, status]);
    return status;
  }
  const id = command.action === "establish" ? command.account : review.account_id;
  if (!id || (review.account_id && review.account_id !== id)) return "refused";
  const { rows: [account] } = await db.query(`SELECT preferred_locale, credential_version, verified_email
    FROM global_accounts WHERE account_id = $1 FOR UPDATE`, [id]);
  if (!account) return "refused";
  const locale = selectLocale(account.preferred_locale);
  const { messages } = pageContext(locale);
  if (command.action === "establish") {
    const token = newToken();
    const link = new URL("/" + locale.bcp47 + "/verify-recovery-mailbox", process.env.LOGIN_ORIGIN);
    if (link.protocol !== "https:" || link.origin !== process.env.LOGIN_ORIGIN) throw Error("Invalid mail origin");
    link.searchParams.set("token", token);
    await db.query(`UPDATE account_recovery_cases SET status = 'awaiting-mailbox', account_id = $2, assessed_version = $3,
      mailbox_verified = false, mailbox_proof_hash = $4, proof_expires_at = clock_timestamp() + $5 * interval '1 millisecond' WHERE case_id = $1`,
    [command.target, id, account.credential_version, digest(token), verificationLifetime]);
    try {
      await sendTransactionalMail({ to: review.contact_email, subject: messages.verifyRecoveryMailbox, text: messages.recoveryMailboxIntro + "\n\n" + link.href });
    } catch (error) {
      console.error(messages.mailUnavailable);
      throw error; // The audit operation rolls back the undelivered proof.
    }
    return "awaiting-mailbox";
  }
  if (review.status !== "awaiting-mailbox" || !review.mailbox_verified || account.credential_version !== review.assessed_version) return "refused";
  await switchVerifiedEmail(db, id, account.verified_email, review.contact_email, messages.emailChanged, messages.emailChangedNotice);
  await db.query("DELETE FROM account_passwords WHERE account_id = $1", [id]);
  await db.query("SELECT end_login_account_session(token_hash) FROM account_sessions WHERE account_id = $1", [id]);
  // Renewable partner grants can outlive the account session and its binding.
  await db.query(`SELECT end_oidc_partner_session(client_id, $1, sid) FROM (
    SELECT DISTINCT t.payload->>'clientId' AS client_id, t.payload->>'sid' AS sid
    FROM oidc_objects t JOIN oidc_objects g ON g.model = 'Grant' AND g.id = t.payload->>'grantId'
    WHERE t.payload->>'accountId' = $1 AND t.payload ? 'sid'
  ) remaining`, [id]);
  await db.query("DELETE FROM oidc_objects WHERE model = 'Grant' AND payload->>'accountId' = $1", [id]);
  await db.query("UPDATE account_recovery_cases SET status = 'resolved' WHERE case_id = $1", [command.target]);
  return "resolved";
}
