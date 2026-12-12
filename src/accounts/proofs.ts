import { createHash, randomBytes } from "node:crypto";

export const digest = (value: string) => createHash("sha256").update(value).digest();
export const newToken = () => randomBytes(32).toString("hex");
export const verificationLifetime = 20 * 60 * 1000;
