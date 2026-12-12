import { parseCookie } from "cookie";
import { Router, type Request, type Response, type ErrorRequestHandler } from "express";
import { Accounts, canonicalEmail, sessionLifetime } from "../accounts/accounts.js";
import type { SendMail } from "../accounts/mail.js";
import type english from "./messages/en.json";
import { formToken, hasValidFormToken, parseForm } from "./form-protection.js";

type Render = (fields: Record<string, unknown>) => string;
const tokenPattern = /^[a-f0-9]{64}$/;
const sessionCookie = (request: Request) => request.secure ? "__Host-login-session" : "login-session";
function readSession(request: Request) {
  const token = parseCookie(request.headers.cookie ?? "")[sessionCookie(request)];
  return token && tokenPattern.test(token) ? token : undefined;
}

export function accountPages(locale: string, messages: typeof english, render: Render,
  accounts: Accounts, origin: string | undefined, sendMail: SendMail) {
  const base = "/" + locale;
  const router = Router();
  const routes = ["/signup", "/login", "/verify", "/account", "/logout"];
  function page(request: Request, response: Response, fields: Record<string, unknown> = {}) {
    response.send(render({ pagePath: request.path.toLowerCase().replace(/\/$/, ""), csrf: formToken(request, response), ...fields }));
  }

  router.all(routes, (_request, response, next) => {
    response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    next();
  });
  router.post(routes, parseForm, (request, response, next) => {
    if (!hasValidFormToken(request)) {
      return page(request, response.status(403), { problem: messages.invalidRequest });
    }
    next();
  });
  router.post(["/signup", "/login", "/verify"], async (request, response, next) => {
    const action = request.path.toLowerCase().replace(/\/$/, "");
    if (!await accounts.allowAttempt(action, request.ip ?? "", request.body.email, request.body.token)) {
      return page(request, response.status(429), { problem: messages.tooManyAttempts });
    }
    next();
  });
  router.get(["/signup", "/login"], (request, response) => page(request, response));
  router.post("/signup", async (request, response) => {
    const email = canonicalEmail(request.body.email);
    const { password, confirmation } = request.body;
    const fields = { email };
    if (!email) return page(request, response.status(422), { ...fields, error: messages.invalidEmail });
    if (typeof password !== "string" || !password) {
      return page(request, response.status(422), { ...fields, error: messages.passwordRequired });
    }
    if (password !== confirmation) {
      return page(request, response.status(422), { ...fields, error: messages.passwordMismatch });
    }
    if (!origin) throw new Error("Account email origin is missing.");
    const link = new URL(base + "/verify", origin);
    const token = await accounts.register(email, password, locale);
    link.searchParams.set("token", token);
    await sendMail({ to: email, subject: messages.verify, text: messages.mailIntro + "\n\n" + link.href });
    page(request, response, { notice: messages.checkMailbox });
  });

  router.get("/verify", (request, response) => {
    const token = request.query.token;
    page(request, response, { token: typeof token === "string" && tokenPattern.test(token) ? token : "" });
  });
  router.post("/verify", async (request, response) => {
    const { token, password } = request.body;
    if (typeof token === "string" && tokenPattern.test(token) && typeof password === "string" && password) {
      await accounts.verifyRegistration(token, password);
    }
    page(request, response, { notice: messages.verifyResult });
  });

  router.post("/login", async (request, response) => {
    const email = canonicalEmail(request.body.email);
    const password = request.body.password;
    const token = email && typeof password === "string" && password && await accounts.signIn(email, password);
    if (!token) return page(request, response.status(401), { email, error: messages.signInFailed });
    response.cookie(sessionCookie(request), token, {
      httpOnly: true, secure: request.secure, sameSite: "lax", path: "/", maxAge: sessionLifetime,
    });
    response.redirect(303, base + "/account");
  });
  router.get("/account", async (request, response) => {
    const token = readSession(request);
    if (!token || !await accounts.session(token)) return response.redirect(303, base + "/login");
    page(request, response);
  });
  router.post("/logout", async (request, response) => {
    const token = readSession(request);
    if (token) await accounts.signOut(token);
    response.clearCookie(sessionCookie(request), { path: "/", secure: request.secure });
    response.redirect(303, base + "/login");
  });
  const failure: ErrorRequestHandler = (error, request, response, _next) => {
    if (error.type === "entity.too.large") {
      return page(request, response.status(413), { problem: messages.accountFormTooLarge });
    }
    page(request, response.status(503), { problem: messages.accountUnavailable });
  };
  router.use(failure);
  return router;
}
