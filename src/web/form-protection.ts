import { digest } from "../accounts/proofs.js";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { parseCookie } from "cookie";
import { urlencoded, type Request, type Response } from "express";

export const sessionCookie = "__Host-login-session";

export const parseForm = urlencoded({ extended: false, limit: "4kb" });

export const tokenPattern = /^[a-f0-9]{64}$/;

function cookieName(request: Request) {
  // On HTTPS the browser enforces a host-only cookie with a root path.
  return request.secure ? "__Host-login-csrf" : "login-csrf";
}

export function browserToken(request: Pick<Request, "headers">, name: string) {
  const token = parseCookie(request.headers.cookie ?? "")[name];
  return token && tokenPattern.test(token) ? token : undefined;
}

export function loginBinding(request: Pick<Request, "headers">) {
  return sessionBinding(browserToken(request, sessionCookie));
}

export function sessionBinding(token: string | undefined) {
  return token ? digest(token).toString("hex") : null;
}

function bindToken(token: string, interaction?: string) {
  return interaction ? createHmac("sha256", token).update(interaction).digest("hex") : token;
}

export function formToken(request: Request, response: Response, interaction?: string) {
  const existing = browserToken(request, cookieName(request));
  if (existing) return bindToken(existing, interaction);

  const token = randomBytes(32).toString("hex");
  response.cookie(cookieName(request), token, {
    httpOnly: true,
    path: "/",
    sameSite: "strict",
    secure: request.secure,
  });
  return bindToken(token, interaction);
}

export function hasValidFormToken(request: Request, interaction?: string) {
  const expected = browserToken(request, cookieName(request));
  const submitted: unknown = request.body?.csrf;
  return expected !== undefined &&
    typeof submitted === "string" &&
    tokenPattern.test(submitted) &&
    timingSafeEqual(Buffer.from(bindToken(expected, interaction), "hex"), Buffer.from(submitted, "hex"));
}

export function submittedEmail(request: Request, interaction?: string) {
  if (!hasValidFormToken(request, interaction)) return "";
  const email = interaction && request.body.action === "language" ? request.body.retryEmail : request.body.email;
  return typeof email === "string" ? email.trim().slice(0, 254) : "";
}

export function uuid(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
    ? value.toLowerCase() : undefined;
}
