import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";

export const digest = (value: string) => createHash("sha256").update(value).digest();
export const newToken = () => randomBytes(32).toString("hex");
export const registrationPolicy = { passwordMinimum: 12, codeDigits: 6, attemptLimit: 5 } as const;
export const registrationCodePattern = `[0-9]{${registrationPolicy.codeDigits}}`;
export const verificationLifetime = 20 * 60 * 1000;
export const resetLifetime = 30 * 60 * 1000;

// Allow one more verification window to request a replacement after expiry.
export const registrationLifetime = 2 * verificationLifetime;

export function newRegistrationCode() {
  const { codeDigits } = registrationPolicy;
  return String(randomInt(10 ** codeDigits)).padStart(codeDigits, "0");
}

// Use the first address as a stable comparison scope, including for registrations
// issued before resends were supported. Only the current digest can verify.
export function replacementCode(token: string, firstEmail: string, issued: Buffer[]) {
  for (;;) {
    const code = newRegistrationCode();
    const tag = registrationDigest(token, firstEmail, code);
    if (!issued.some(previous => previous.equals(tag))) return { code, tags: [...issued, tag] };
  }
}

// The random registration cookie is the key. A database dump contains only its hash,
// so the six-digit space cannot be searched offline using the stored values alone.
export function registrationDigest(token: string, email: string, code: string) {
  return createHmac("sha256", token).update(`registration:${email}:${code}`).digest();
}
