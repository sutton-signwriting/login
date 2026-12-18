import { createHash, createHmac, randomBytes } from "node:crypto";

export const digest = (value: string) => createHash("sha256").update(value).digest();
export const newToken = () => randomBytes(32).toString("hex");
export const registrationPolicy = { passwordMinimum: 12, codeDigits: 6, attemptLimit: 5 } as const;
export const registrationCodePattern = `[0-9]{${registrationPolicy.codeDigits}}`;
export const verificationLifetime = 20 * 60 * 1000;

// The random registration cookie is the key. A database dump contains only its hash,
// so the six-digit space cannot be searched offline using the stored values alone.
export function registrationDigest(token: string, email: string, code: string) {
  return createHmac("sha256", token).update(`registration:${email}:${code}`).digest();
}
