# Coding standards

- **Keep identity stable.** Bind a Global Account to its issuer and immutable subject. Email, handles and linked usernames can change. Let the OIDC provider enforce protocol checks and recent authentication.
- **Check authority at the action.** Derive the site from the registered client. Require a current Site Grant covering the site, geography and action before privileged writes. SignPuddle owns Collection Grants. Only the Operator CLI can change global admin authority.
- **Protect the whole transition.** Use one transaction and one database client for locks, checks and dependent writes. Serialize competing renewals and recheck session validity under lock so a stale request cannot revive a revoked session.
- **Make the form work without JavaScript.** Preserve the chosen action, locale and safe input through server validation. Never echo secrets or reveal account existence in recovery errors. Enhance the same submission path.
- **Prove the outcome.** Choose the fastest public interface that exposes the behavior. Get expected values from the contract or a worked example. For denied actions, check both the response and what remained unchanged or private.
- **Extract a shared decision.** Centralize policy that must agree across callers. Leave similar steps separate when their rules can evolve independently. Wait for a concrete use before adding extension points.
