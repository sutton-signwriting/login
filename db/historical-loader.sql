-- Apply only on staging, as schema owner, to a separate operator login.
BEGIN;
GRANT USAGE ON SCHEMA public TO :"loader_role";
-- Row locking requires UPDATE on at least one column.
GRANT SELECT, UPDATE (singleton) ON oidc_registered_sites TO :"loader_role";
GRANT SELECT, INSERT ON legacy_claim_accounts TO :"loader_role";
GRANT SELECT (source, legacy_username, account_id) ON legacy_identities TO :"loader_role";
GRANT SELECT ON historical_handle_names, historical_handle_collisions TO :"loader_role";
GRANT INSERT, DELETE ON handle_reconciliation TO :"loader_role";
GRANT EXECUTE ON FUNCTION reconcile_handles(text[]) TO :"loader_role";
COMMIT;
