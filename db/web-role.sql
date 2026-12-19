-- Apply as the schema owner after the Login schema. Set psql's web_role variable.
BEGIN;

GRANT USAGE ON SCHEMA public TO :"web_role";

GRANT SELECT, INSERT, UPDATE ON global_accounts, account_passwords TO :"web_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON pending_registrations, account_sessions, account_attempts,
  account_recovery_tokens, email_change_notices TO :"web_role";
GRANT SELECT, INSERT ON former_account_emails TO :"web_role";
GRANT INSERT ON account_recovery_audit TO :"web_role";
REVOKE ALL ON account_recovery_cases FROM :"web_role";
GRANT SELECT ON account_recovery_cases TO :"web_role";
GRANT INSERT (account_id, claimed_email, contact_email),
  UPDATE (mailbox_verified, mailbox_proof_hash, proof_expires_at) ON account_recovery_cases TO :"web_role";

GRANT SELECT, INSERT, UPDATE ON oidc_registered_sites TO :"web_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON oidc_objects, oidc_session_bindings, oidc_logout_deliveries TO :"web_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON partner_lookup_limits TO :"web_role";
GRANT SELECT, INSERT, UPDATE (requests) ON partner_search_metrics TO :"web_role";
GRANT INSERT ON partner_inspection_audit TO :"web_role";
GRANT EXECUTE ON FUNCTION cancel_partner_inspection(timestamptz, xid) TO :"web_role";
GRANT EXECUTE ON FUNCTION expire_partner_inspections() TO :"web_role";
GRANT INSERT ON oidc_logout_audit TO :"web_role";

REVOKE ALL ON site_grants, web_site_grants, site_grant_audit, operator_audit FROM :"web_role";
GRANT SELECT ON site_grants TO :"web_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON web_site_grants TO :"web_role";
GRANT INSERT ON site_grant_audit TO :"web_role";

REVOKE ALL ON legacy_claim_accounts, handle_reconciliation FROM :"web_role";
REVOKE EXECUTE ON FUNCTION reconcile_handles(text[]) FROM :"web_role";
GRANT SELECT ON handle_reconciliation, historical_handle_names, historical_handle_collisions TO :"web_role";
GRANT SELECT (source, legacy_username, password_md5, recovery_mailbox), UPDATE (password_md5)
  ON legacy_claim_accounts TO :"web_role";
GRANT SELECT, INSERT, DELETE ON legacy_email_selections, legacy_email_declines TO :"web_role";
GRANT SELECT, INSERT, DELETE, UPDATE (expires_at) ON legacy_password_proofs TO :"web_role";
GRANT SELECT, INSERT ON legacy_identities TO :"web_role";
GRANT SELECT, INSERT (issuer, source, legacy_username), UPDATE (next_attempt, acknowledged_at)
  ON legacy_claim_deliveries TO :"web_role";
GRANT SELECT, INSERT, DELETE, UPDATE (revision, evidence, manual_assistance, question, replies) ON legacy_claim_requests TO :"web_role";
GRANT SELECT, INSERT, DELETE, UPDATE (token_hash, recipient, evidence, expires_at)
  ON legacy_recovery_tokens TO :"web_role";
GRANT SELECT, INSERT ON legacy_review_audit TO :"web_role";

GRANT SELECT ON place_countries, place_subdivisions, directory_entries, public_directory_entries TO :"web_role";
GRANT INSERT (entry_id, submitter_id, name, category, country, region, description, website, evidence),
  UPDATE (name, category, country, region, description, website, evidence, status, revision)
  ON directory_entries TO :"web_role";
GRANT SELECT, INSERT ON directory_reviews TO :"web_role";
GRANT SELECT, INSERT, UPDATE (name, category, country, region, description, website)
  ON directory_publications TO :"web_role";

GRANT SELECT, INSERT, UPDATE (count) ON activity_telemetry TO :"web_role";

COMMIT;
