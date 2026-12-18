import { randomBytes } from "node:crypto";
import { EncryptJWT, jwtDecrypt } from "jose";
import { digest } from "../accounts/proofs.js";
import type { ActingSession, LocalGrant } from "../delegated-grants.js";

// Only the issuer can produce a review. Keep the person and proposal out of
// authorization URLs, and invalidate outstanding forms on process restart.
const key = randomBytes(32);
type Addition = { target: string; proposed: LocalGrant; version?: string };

export function sealReview(session: ActingSession, addition: Addition) {
  return new EncryptJWT({ ...addition, binding: digest(session.token).toString("hex") })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setSubject(session.accountId).setExpirationTime("2h").encrypt(key);
}

export async function openReview(session: ActingSession, token: unknown, purpose: "resume" | "confirm") {
  if (typeof token !== "string") return;
  try {
    const { payload } = await jwtDecrypt<Addition>(token, key, { subject: session.accountId });
    if (purpose === "resume") return payload.version ? undefined : payload;
    if (payload.version && payload.binding === digest(session.token).toString("hex")) return payload;
  } catch {
    // An expired or altered form cannot authorize a write.
  }
}
