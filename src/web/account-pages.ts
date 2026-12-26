import type { LauncherApp } from "../oidc/provider.js";
import { textField } from "../form-text.js";
import { updateAssistance } from "../accounts/assistance.js";
import { digest, registrationCodePattern, registrationPolicy, registrationLifetime, resetLifetime, verificationLifetime } from "../accounts/proofs.js";
import { loginTask, signInPath } from "./login-task.js";
import type { AdminShortcut } from "./admin-destinations.js";
import type { adminPage } from "./admin-page.js";
import type { LegacyReviews } from "../accounts/legacy-reviews.js";
import type { LegacyClaims } from "../accounts/legacy-claims.js";
import { errors, type Provider } from "oidc-provider";
import type { Pool } from "pg";
import type { DelegatedGrants } from "../delegated-grants.js";
import { Router, urlencoded, type Request, type RequestHandler, type Response, type ErrorRequestHandler } from "express";
import { Accounts, canonicalEmail, hasPassword, sessionLifetime, type AccountAction } from "../accounts/accounts.js";
import { sharedProfile, type ProfileFields, type Profiles } from "../accounts/profiles.js";
import { placeSelectionError, type localizedPlaceOptions } from "./place-options.js";
import { parseProfileForm, profileError, profileInput, signLanguageCodes } from "./profile-form.js";
import { boundInteraction, partnerInteraction, resetPartnerPassword, verifyPartnerRegistration } from "./partner-interaction.js";
import { signWritingName } from "./signwriting-name.js";
import type { SendMail } from "../accounts/mail.js";
import type english from "./messages/en.json";
import { browserToken, sessionCookie, formToken, hasValidFormToken, parseForm, submittedEmail, tokenPattern, uuid } from "./form-protection.js";

const linkingCookie = "__Host-login-linking";
const registrationCookie = "__Host-login-registration";
const legacyProofCookie = "__Host-login-legacy-proof";

type Render = (fields: Record<string, unknown>) => string;

// A display hint only. Never persist the raw user agent or use it for authorization.
function deviceLabel(request: Request) {
  const agent = request.get("user-agent") ?? "";
  const browser = [
    [/Edg(iOS|A)?\//, "Edge"], [/OPR\//, "Opera"], [/Firefox\/|FxiOS\//, "Firefox"],
    [/Chrome\/|CriOS\//, "Chrome"], [/Safari\//, "Safari"],
  ] as const;
  const platform = ["iPhone", "iPad", "Android", "Windows", "Macintosh", "Linux"].find(name => agent.includes(name));
  return [browser.find(([pattern]) => pattern.test(agent))?.[1], platform].filter(Boolean).join(" · ");
}

function validToken(token: unknown) {
  return typeof token === "string" && tokenPattern.test(token) ? token : "";
}

export interface AccountPageServices {
  launcherApps: LauncherApp[];
  accounts: Accounts;
  profiles: Profiles;
  legacyClaims: LegacyClaims;
  origin: string | undefined;
  sendMail: SendMail;
  deliverNotice(id: string): void;
  administration?: { issuer: Provider; pool: Pool; grants: DelegatedGrants; reviews: LegacyReviews };
}

export function accountPages(locale: string, messages: typeof english, render: Render,
  placeOptions: ReturnType<typeof localizedPlaceOptions>, services: AccountPageServices,
  adminLinks: (ReturnType<typeof adminPage>["link"] & { shortcut: AdminShortcut })[]) {
  const { accounts, profiles, legacyClaims, origin, sendMail, deliverNotice, administration } = services;
  const base = "/" + locale;
  const { passwordMinimum } = registrationPolicy;
  const passwordHint = messages.passwordMinimum.replace("{minimum}", String(passwordMinimum));
  const resetMinutes = String(resetLifetime / 60_000);
  const resetMailIntro = messages.resetMailIntro.replace("{minutes}", resetMinutes);
  const resetRequested = messages.resetRequested.replace("{minutes}", resetMinutes);
  const routesWithPartner = Router();
  const router = Router();
  function registrationCookieName(response: Response) {
    const registration = response.locals.partnerFlow;
    return registration ? registrationCookie + "-" + registration.uid : registrationCookie;
  }
  const issuer = administration?.issuer;
  const titles: Record<string, string> = {
    "/change-email": messages.changeEmail, "/verify-email-change": messages.verifyEmailChange,
    "/recovery-review": messages.recoveryReview, "/verify-recovery-mailbox": messages.verifyRecoveryMailbox,
    "/change-password": messages.changePassword, "/sessions": messages.sessions,
    "/forgot-password": messages.forgotPassword, "/reset-password": messages.resetPassword,
    "/signup": messages.signup, "/login": messages.login, "/verify": messages.verify,
    "/connect-signpuddle": messages.linkedIdentities, "/recover-signpuddle": messages.recoverSignPuddle,
    "/verify-signpuddle": messages.verifySignPuddle, "/assist-signpuddle": messages.requestAssistance,
    "/account": messages.account, "/logout": messages.logout, "/profile": messages.profile,
  };
  const routes = Object.keys(titles);
  function returnTask(request: Request) {
    const task = request.query.task;
    if (task === "verify-signpuddle" && browserToken(request, legacyProofCookie)) return task;
    if (typeof task === "string" && adminLinks.some(link => link.path === base + "/" + task)) return task;
    return loginTask(task);
  }
  function accountPath(request: Request) {
    return request.path.toLowerCase().replace(/\/$/, "") || "/login";
  }
  function switchingAccount(request: Request) {
    return accountPath(request) === "/login" && request.query.switch === "1";
  }
  const signupQueries = { offer: "?signup=offer", link: "?signup=link" };
  function signupStep(request: Request) {
    const step = request.query.signup;
    if (accountPath(request) === "/connect-signpuddle" && (step === "offer" || step === "link")) return step;
  }
  function page(request: Request, response: Response, fields: Record<string, unknown> = {}) {
    const pagePath = accountPath(request);
    const step = signupStep(request);
    const login = pagePath === "/login";
    const emailForm = login || pagePath === "/signup" || pagePath === "/forgot-password" || pagePath === "/change-email";
    const email = emailForm ? submittedEmail(request, response.locals.partnerFlow?.uid) : "";
    response.send(render({ pagePath, flowBase: response.locals.partnerFlow?.loginUrl ?? base, loginUrl: base + "/login", email, task: login && returnTask(request),
      switching: switchingAccount(request), passwordMinimum, passwordHint, registrationCodePattern,
      title: titles[pagePath], signupLinking: step === "link", localeQuery: step && signupQueries[step],
      csrf: formToken(request, response, response.locals.partnerFlow?.uid), ...response.locals.partnerFlow, ...fields }));
  }

  router.all(["/", ...routes], (_request, response, next) => {
    response.set({ "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" });
    next();
  });
  const requireFormToken: RequestHandler = (request, response, next) => {
    if (!hasValidFormToken(request, response.locals.partnerFlow?.uid)) {
      return page(request, response.status(403), { problem: messages.invalidRequest });
    }
    next();
  };
  // Missing or mismatched interactions must not disclose the site or offer a live form.
  function rejectInteraction(response: Response, status: number) {
    const interactionProblem = status === 503 ? messages.accountUnavailable : messages.invalidRequest;
    response.status(status).send(render({ pagePath: "/login", title: messages.login, interactionProblem }));
  }
  function validOrigin(request: Request) {
    const source = request.get("origin");
    const expected = request.secure && origin ? origin : request.protocol + "://" + request.get("host");
    const site = request.get("sec-fetch-site");
    // A no-referrer form can send Origin: null even on a same-origin navigation.
    const redacted = source === "null" && site === "same-origin";
    return site !== "cross-site" && (!source || source === expected || redacted);
  }
  const checkOrigin: RequestHandler = (request, response, next) => {
    if (!validOrigin(request)) {
      return page(request, response.status(403), { problem: messages.invalidRequest });
    }
    next();
  };
  router.post(["/login", "/signup", "/verify", "/forgot-password", "/reset-password", "/change-password",
    "/change-email", "/verify-email-change", "/sessions"], checkOrigin);
  router.post(routes.filter(path => path !== "/profile" && path !== "/connect-signpuddle" && path !== "/assist-signpuddle"), parseForm, requireFormToken);
  // Allow ten URL-encoded sources and explanations in any script.
  router.post("/assist-signpuddle", urlencoded({ extended: false, limit: "160kb" }), requireFormToken);
  // A shared mailbox can submit hundreds of independent radio groups.
  router.post("/connect-signpuddle", urlencoded({ extended: false, limit: "64kb", parameterLimit: 4096 }), requireFormToken);
  router.post("/profile", parseProfileForm, requireFormToken);

  router.post(["/signup", "/forgot-password"], (request, response, next) => {
    if (response.locals.partnerFlow && request.body.action === "language") return page(request, response);
    next();
  });

  function throttle(action: AccountAction): RequestHandler {
    return async (request, response, next) => {
      const token = request.body.token;
      if (!await accounts.allowAttempt(action, request.ip ?? "", request.body.email, token)) {
        return page(request, response.status(429), { problem: messages.tooManyAttempts });
      }
      next();
    };
  }
  async function sendLink(proofs: Accounts | LegacyClaims, to: string, path: string, token: string, subject: string, intro: string) {
    try {
      if (!origin) throw new Error("Account email origin is missing.");
      const link = new URL(base + path, origin);
      link.searchParams.set("token", token);
      await sendMail({ to, subject, text: intro + "\n\n" + link.href });
      return true;
    } catch {
      await proofs.discardRecoveryToken(token);
      return false;
    }
  }

  function passwordError(password: unknown, confirmation: unknown) {
    if (!hasPassword(password)) return messages.passwordRequired;
    if (password !== confirmation) return messages.passwordMismatch;
    if (Array.from(password).length < passwordMinimum) return passwordHint;
  }

  router.post("/forgot-password", throttle("forgot-password"), async (request, response) => {
    const email = canonicalEmail(request.body.email);
    if (!email) return page(request, response.status(422), { error: messages.invalidEmail });
    const uid = response.locals.partnerFlow?.uid;
    const token = await accounts.requestPasswordReset(email, uid);
    const path = uid ? `/partner/${uid}/reset-password` : "/reset-password";
    if (token && !await sendLink(accounts, email, path, token, messages.resetPassword, resetMailIntro)) {
      return page(request, response.status(503), { email, error: messages.mailUnavailable });
    }
    page(request, response, { email, notice: resetRequested });
  });

  router.post("/recovery-review", throttle("recovery-review"), async (request, response) => {
    const email = canonicalEmail(request.body.email);
    const contact = canonicalEmail(request.body.contactEmail);
    if (!email || !contact) {
      return page(request, response.status(422), { email, contact, error: messages.reviewAddressError });
    }
    await accounts.openRecoveryCase(email, contact);
    page(request, response, { notice: messages.reviewRequested });
  });

  function unusableReset(request: Request, response: Response) {
    page(request, response.status(422), { error: messages.resetUnavailable });
  }

  router.post("/reset-password", throttle("reset-password"), async (request, response) => {
    const { token, password, confirmation } = request.body;
    const proof = validToken(token);
    if (!proof || !await accounts.usablePasswordReset(proof, response.locals.partnerFlow?.uid)) return unusableReset(request, response);
    const error = passwordError(password, confirmation);
    if (error) return page(request, response.status(422), { token: proof, error });
    const changed = response.locals.partnerFlow && administration
      ? await resetPartnerPassword(administration, accounts, request, response, proof, password)
      : await accounts.resetPassword(proof, password);
    if (!changed) return unusableReset(request, response);
    page(request, response, { title: messages.resetComplete, notice: messages.resetSuccess });
  });

  router.get(["/signup", "/forgot-password", "/recovery-review"], (request, response) => page(request, response));
  router.get(["/", "/login"], async (request, response) => {
    const session = browserToken(request, sessionCookie);
    if (!switchingAccount(request) && session && await accounts.session(session)) return response.redirect(303, base + "/account");
    page(request, response);
  });
  router.post("/signup", throttle("signup"), async (request, response) => {
    const email = canonicalEmail(request.body.email);
    const { password, confirmation } = request.body;
    if (!email) return page(request, response.status(422), { error: messages.invalidEmail });
    const error = passwordError(password, confirmation);
    if (error) return page(request, response.status(422), { error });
    const { token, code } = await accounts.register(email, password, locale);
    try {
      await sendRegistrationCode(email, code);
    } catch {
      await accounts.discardRegistration(token);
      return page(request, response.status(503), { email, error: messages.mailUnavailable });
    }
    setRegistrationCookie(response, token);
    response.redirect(303, request.baseUrl + "/verify");
  });

  function sendRegistrationCode(email: string, code: string) {
    return sendMail({ to: email, subject: messages.verify, text: messages.mailIntro + "\n\n" + code });
  }

  function setRegistrationCookie(response: Response, token: string) {
    response.cookie(registrationCookieName(response), token, {
      httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: registrationLifetime,
    });
  }

  router.get("/reset-password", async (request, response) => {
    const token = validToken(request.query.token);
    if (!token || !await accounts.usablePasswordReset(token, response.locals.partnerFlow?.uid)) return unusableReset(request, response);
    page(request, response, { token });
  });
  router.get(["/verify-email-change", "/verify-recovery-mailbox"], (request, response) => {
    const token = request.query.token;
    page(request, response, { token: validToken(token) });
  });
  router.get("/verify", async (request, response) => {
    const token = browserToken(request, registrationCookieName(response));
    const pending = token ? await accounts.pendingRegistration(token) : undefined;
    if (issuer && response.locals.partnerFlow) await boundInteraction(issuer, request, response);
    const error = !pending ? messages.verifyResult : pending.expired ? messages.expiredCode : undefined;
    page(request, response, { email: pending?.email, error });
  });

  function setSession(response: Response, token: string) {
    response.cookie(sessionCookie, token, {
      httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: sessionLifetime,
    });
  }
  router.post("/verify", async (request, response) => {
    const token = browserToken(request, registrationCookieName(response));
    const { action, email, code } = request.body;
    const submit = () => accounts.submitRegistration(token, request.ip ?? "", deviceLabel(request),
      action === "change" ? { action, email } : action === "resend" ? { action } : { action: "verify", code });
    const registration = response.locals.partnerFlow;
    const result = registration && administration
      ? await verifyPartnerRegistration(administration, accounts, legacyClaims, request, response, submit)
      : await submit();
    const correction = action === "change" && typeof email === "string" ? email.trim().slice(0, 254) : undefined;
    if (result.status === "renewed") {
      try {
        await sendRegistrationCode(result.email, result.code);
      } catch {
        const pending = await accounts.pendingRegistration(result.token);
        return page(request, response.status(503), { email: pending?.email, correction, problem: messages.mailUnavailable });
      }
      if (!await result.activate()) return response.redirect(303, request.baseUrl + "/verify");
      setRegistrationCookie(response, result.token);
      return page(request, response, { email: result.email, notice: messages.latestCode });
    }
    if (result.status === "limited") {
      return page(request, response.status(429), { email: result.email, correction, problem: messages.tooManyAttempts });
    }
    if (result.status !== "verified") {
      const errors = {
        invalidEmail: messages.invalidEmail, missing: messages.verifyResult, exhausted: messages.verifyResult, wrong: messages.wrongCode,
        expired: messages.expiredCode, incomplete: messages.incompleteCode,
      };
      return page(request, response.status(422), { email: result.email, correction, error: errors[result.status] });
    }
    setSession(response, result.session);
    response.clearCookie(registrationCookieName(response), { path: "/", secure: true });
    if ("resume" in result) {
      if (typeof result.resume === "string") return response.redirect(303, result.resume);
    } else {
      const { matches } = await legacyClaims.emailMatches({ id: result.id, token: result.session });
      if (!matches.length) return response.redirect(303, base + "/profile");
    }
    response.cookie(linkingCookie, linkingMarker(result.session), {
      httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: sessionLifetime,
    });
    response.redirect(303, request.baseUrl + "/connect-signpuddle" + signupQueries.offer);
  });

  async function signIn(request: Request, requiredAccount?: string) {
    const email = canonicalEmail(request.body.email);
    const password = request.body.password;
    const token = email && typeof password === "string" && password && await accounts.signIn(email, password, deviceLabel(request), requiredAccount);
    return token || undefined;
  }
  router.post("/login", throttle("login"), async (request, response) => {
    const token = await signIn(request);
    if (!token) {
      return page(request, response.status(401), { error: messages.signInFailed });
    }
    setSession(response, token);
    const task = returnTask(request);
    response.redirect(303, base + "/" + (task || "account"));
  });
  if (administration) routesWithPartner.use("/partner/:uid", partnerInteraction(
    administration, accounts, profiles, locale, { signIn, setSession, validOrigin, reject: rejectInteraction }, messages, render), (request, response, next) => {
      if (response.locals.standaloneReset) {
        if (request.method !== "GET") return unusableReset(request, response);
      } else if (!response.locals.partnerFlow) return next();
      router(request, response, next);
    });
  async function currentProfile(request: Request, response: Response) {
    const token = browserToken(request, sessionCookie);
    const id = token && await accounts.session(token);
    const profile = id ? await profiles.get(id) : undefined;
    if (token && id && profile) return { id, token, profile };
    response.redirect(303, request.path === "/verify-signpuddle" && browserToken(request, legacyProofCookie)
      ? base + "/login?task=verify-signpuddle" : signInPath(base, request.path));
  }

  function linkingMarker(session: string) {
    return digest("signup-linking:" + session).toString("hex");
  }

  async function linkingProfile(request: Request, response: Response) {
    const current = await currentProfile(request, response);
    if (!current) return;
    const signup = signupStep(request);
    if (signup && (current.profile.profile_completed || browserToken(request, linkingCookie) !== linkingMarker(current.token))) {
      response.redirect(303, base + "/account");
      return;
    }
    return { ...current, signup };
  }

  async function linkedIdentities(id: string) {
    return { identities: await legacyClaims.linkedIdentities(id), ...await legacyClaims.assistanceStatus(id) };
  }

  router.get("/connect-signpuddle", async (request, response) => {
    const current = await linkingProfile(request, response);
    if (!current) return;
    const view = await legacyClaims.emailMatches(current);
    if (current.signup && !view.matches.length) return response.redirect(303, response.locals.partnerFlow?.loginUrl ?? base + "/profile");
    if (current.signup === "offer") {
      return page(request, response, {
        title: messages.signPuddleAccounts, matchCount: view.matches.length, linkQuery: signupQueries.link,
      });
    }
    page(request, response, {
      ...view,
      ...await linkedIdentities(current.id), submitted: request.query.submitted === "1",
    });
  });
  router.post("/connect-signpuddle", async (request, response) => {
    const current = await linkingProfile(request, response);
    if (!current) return;
    const { legacyUsername, password, proof, action } = request.body;
    const signup = current.signup === "link";
    if (!current.signup && action === "reply") {
      const caseId = uuid(request.body.caseId);
      const revision = uuid(request.body.revision);
      const reply = textField(request.body.reply)?.replaceAll("\r\n", "\n");
      if (!reply || reply.length > 1000) {
        return page(request, response.status(422), {
          ...await linkedIdentities(current.id), ...await legacyClaims.emailMatches(current),
          invalidReply: { caseId, revision, reply },
        });
      }
      const answered = caseId && revision && await legacyClaims.replyToQuestion(current, caseId, revision, reply);
      if (!answered) return page(request, response.status(409), { problem: messages.legacyProofStale });
      return page(request, response, {
        ...await linkedIdentities(current.id), ...await legacyClaims.emailMatches(current), answered,
      });
    }
    if (signup && action === "language") {
      const reference = validToken(request.body.reference);
      const view = reference && await legacyClaims.signupChoices(current, reference);
      if (!view) return page(request, response.status(409), { problem: messages.legacyProofStale });
      return page(request, response, { ...view, choiceReference: reference });
    }
    if ((action === "reviewMatches" || action === "confirmMatches") &&
      !await accounts.allowLegacyAttempt(request.ip ?? "", current.id, "", action)) {
      return page(request, response.status(429), { problem: messages.tooManyAttempts });
    }
    if (action === "reviewMatches") {
      const choices = new Map<number, "link" | "decline" | "later">();
      for (const [key, value] of Object.entries(request.body)) {
        if (!key.startsWith("choice")) continue;
        if (!/^choice[1-9][0-9]*$/.test(key) || (value !== "link" && value !== "decline" && value !== "later")) {
          return page(request, response.status(422), { problem: messages.invalidRequest });
        }
        choices.set(Number(key.slice(6)), value);
      }
      const review = await legacyClaims.reviewMatches(current, validToken(request.body.version), choices,
        validToken(request.body.recovery) || undefined);
      if (!review) return page(request, response.status(409), { problem: messages.legacyProofStale });
      if ("invalid" in review) return page(request, response.status(422), {
        ...review, matchError: messages.matchRequired, ...await linkedIdentities(current.id),
      });
      return page(request, response, { ...review, choiceReference: signup && review.selection });
    }
    if (action === "confirmMatches") {
      const selection = validToken(request.body.selection);
      const receipt = await legacyClaims.confirmMatches(current, selection, signup);
      if (!receipt) return page(request, response.status(409), { problem: messages.legacyProofStale });
      return page(request, response, { receipt, choiceReference: signup && selection });
    }
    if (action === "cancelMatches") {
      await legacyClaims.cancelMatches(current, validToken(request.body.selection));
      return response.redirect(303, request.baseUrl + "/connect-signpuddle" + (current.signup ? signupQueries.link : ""));
    }
    if (action !== undefined || proof !== undefined) {
      const decidedUsername = (action === "confirm" || action === "cancel") && typeof proof === "string"
        && await legacyClaims.decidePasswordClaim(current, proof, action);
      if (!decidedUsername) return page(request, response.status(409), { problem: messages.legacyProofStale });
      const { handleChoices } = await profiles.handleChoices(current.id);
      return page(request, response, {
        ...await linkedIdentities(current.id),
        decidedUsername, canceled: action === "cancel",
        protection: handleChoices.find(choice => choice.spelling === decidedUsername),
      });
    }
    const username = typeof legacyUsername === "string" ? legacyUsername : "";
    if (!await accounts.allowLegacyAttempt(request.ip ?? "", current.id, username)) {
      return page(request, response.status(429), { problem: messages.tooManyAttempts });
    }
    const validUsername = username && !username.includes("\0");
    let error;
    if (!validUsername) error = messages.legacyUsernameRequired;
    else if (typeof password !== "string" || !password) error = messages.passwordRequired;
    const pending = !error && await legacyClaims.prove(current, username, password);
    if (!pending) return page(request, response.status(422), {
      error: error || messages.legacyProofFailed, legacyUsername: validUsername ? username : "",
      ...await linkedIdentities(current.id),
    });
    page(request, response, { proof: pending, legacyUsername: username, destination: current.profile.verified_email });
  });

  router.get("/assist-signpuddle", async (request, response) => {
    const current = await currentProfile(request, response);
    if (current) page(request, response, await legacyClaims.assistanceDraft(current, ""));
  });
  router.post("/assist-signpuddle", async (request, response) => {
    const current = await currentProfile(request, response);
    if (!current) return;
    const reference = validToken(request.body.draft);
    const stale = () => page(request, response.status(409), { problem: messages.legacyProofStale });
    if (request.body.action === "cancel") {
      if (reference) await legacyClaims.saveAssistance(current, reference);
      return response.redirect(303, base + "/connect-signpuddle");
    }
    if (request.body.action === "submit") {
      if (!await accounts.allowLegacyAttempt(request.ip ?? "", current.id, "", "assistance")) {
        return page(request, response.status(429), { problem: messages.tooManyAttempts });
      }
      const receipt = reference && await legacyClaims.submitAssistance(current, reference);
      if (!receipt) return stale();
      return page(request, response, { receipt });
    }
    const draft = await legacyClaims.assistanceDraft(current, reference);
    if (!draft) return stale();
    const error = updateAssistance(draft, request.body);
    if (error === "invalidRequest") return page(request, response.status(422), { problem: messages.invalidRequest });
    const next = await legacyClaims.saveAssistance(current, reference, draft);
    if (!next) return stale();
    page(request, response.status(error ? 422 : 200), { ...draft, draft: next, error });
  });

  const recoveryPath = "/recover-signpuddle";
  router.get(recoveryPath, async (request, response) => {
    if (await currentProfile(request, response)) page(request, response, { submitted: request.query.submitted === "1" });
  });
  router.post(recoveryPath, async (request, response) => {
    const current = await currentProfile(request, response);
    if (!current) return;
    if (request.body.action === "review") return response.redirect(303, base + "/assist-signpuddle");
    const username = request.body.legacyUsername;
    const evidence = request.body.evidence ?? "";
    const validEvidence = typeof evidence === "string" && !evidence.includes("\0") && evidence.length <= 1000;
    if (typeof username !== "string" || !username || username.includes("\0")) {
      return page(request, response.status(422), {
        error: messages.legacyUsernameRequired, evidence: validEvidence ? evidence : "",
      });
    }
    if (!await accounts.allowLegacyAttempt(request.ip ?? "", current.id, username, "legacy-recovery")) {
      return page(request, response.status(429), { problem: messages.tooManyAttempts });
    }
    if (!validEvidence) {
      return page(request, response.status(422), {
        error: messages.legacyEvidenceError, legacyUsername: username,
      });
    }
    const proof = await legacyClaims.requestRecovery(current.id, username, evidence.trim());
    if (proof && !await sendLink(legacyClaims, proof.mailbox, "/verify-signpuddle", proof.token,
      messages.verifySignPuddle, messages.legacyMailIntro)) {
      return page(request, response.status(503), { legacyUsername: username, evidence, error: messages.mailUnavailable });
    }
    response.redirect(303, base + recoveryPath + "?submitted=1");
  });
  router.get("/verify-signpuddle", async (request, response) => {
    const incoming = validToken(request.query.token);
    const token = request.query.token === undefined ? browserToken(request, legacyProofCookie) : incoming;
    if (incoming) {
      response.cookie(legacyProofCookie, incoming, {
        httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: verificationLifetime,
      });
    }
    const session = browserToken(request, sessionCookie);
    if (!session || !await accounts.session(session)) {
      return response.redirect(303, base + "/login" + (token ? "?task=verify-signpuddle" : ""));
    }
    if (!token) return response.redirect(303, base + "/recover-signpuddle");
    // Bind confirmation to the displayed proof even if another tab opens a newer link.
    page(request, response, { proof: digest(token).toString("hex") });
  });
  router.post("/verify-signpuddle", async (request, response) => {
    const current = await currentProfile(request, response);
    if (!current) return;
    if (!await accounts.allowLegacyAttempt(request.ip ?? "", current.id, "", "legacy-redeem")) {
      return page(request, response.status(429), { problem: messages.tooManyAttempts });
    }
    const pending = browserToken(request, legacyProofCookie);
    const confirmed = pending && request.body.proof === digest(pending).toString("hex");
    const token = confirmed ? pending : validToken(request.body.token);
    const matches = token && await legacyClaims.redeem(current, token);
    if (confirmed) response.clearCookie(legacyProofCookie, { path: "/", secure: true });
    if (matches) return page(request, response, {
      pagePath: "/connect-signpuddle", title: messages.linkedIdentities,
      ...matches, ...await linkedIdentities(current.id),
    });
    response.redirect(303, base + "/connect-signpuddle?submitted=1");
  });

  router.all("/change-password", async (request, response) => {
    const session = browserToken(request, sessionCookie);
    const form = session && await accounts.passwordForm(session);
    if (!session || !form) return response.redirect(303, signInPath(base, request.path));
    const { id, proof } = form;
    if (request.method !== "POST") return page(request, response, { proof });
    if (request.body.proof !== proof) return page(request, response.status(403), { problem: messages.invalidRequest });
    const { currentPassword, password, confirmation } = request.body;
    const error = hasPassword(currentPassword) ? passwordError(password, confirmation) : messages.checkCurrentPassword;
    if (error) return page(request, response.status(422), { proof, error });
    const result = await accounts.changePassword(session, id, proof, currentPassword, password);
    if (result === "limited") return page(request, response.status(429), { proof, error: messages.tooManyAttempts });
    if (result === "denied") return page(request, response.status(401), { proof, error: messages.checkCurrentPassword });
    if (result !== "changed") return page(request, response.status(403), { problem: messages.invalidRequest });
    page(request, response, { notice: messages.passwordChanged });
  });

  const changeEmail: RequestHandler = async (request, response) => {
    const session = browserToken(request, sessionCookie);
    const id = session && await accounts.session(session);
    if (!id) return response.redirect(303, signInPath(base, request.path));
    const show = async (status: number, fields = {}) => {
      const addresses = await accounts.emailStatus(id);
      page(request, response.status(status), { addresses, ...fields });
    };
    if (request.method !== "POST") return show(200);
    if (request.body.cancel !== undefined) {
      const cancellation = validToken(request.body.cancel);
      if (!cancellation || !await accounts.cancelEmailChange(session, id, cancellation)) {
        return page(request, response.status(403), { problem: messages.invalidRequest });
      }
      return show(200, { notice: messages.emailChangeCanceled });
    }
    const email = canonicalEmail(request.body.email);
    const password = request.body.password;
    if (!email) return show(422, { error: messages.invalidEmail });
    if (typeof password !== "string" || !password) {
      return show(422, { email, error: messages.passwordRequired });
    }
    const result = await accounts.requestEmailChange(session, id, email, password);
    if (result.status === "stale") return page(request, response.status(403), { problem: messages.invalidRequest });
    if (result.status === "limited") return page(request, response.status(429), { problem: messages.tooManyAttempts });
    if (result.status === "denied") return show(401, { email, error: messages.checkCurrentPassword });
    if (result.token) {
      const sent = await sendLink(accounts, email, "/verify-email-change", result.token, messages.verifyEmailChange, messages.changeMailIntro);
      if (await accounts.session(session) !== id) return response.redirect(303, signInPath(base, request.path));
      if (!sent) return show(503, { email, error: messages.mailUnavailable });
    }
    return show(200, { email: "", notice: messages.changeRequested });
  };
  router.get("/change-email", changeEmail);
  router.post("/change-email", throttle("change-email"), changeEmail);

  router.post("/verify-recovery-mailbox", throttle("verify-recovery-mailbox"), async (request, response) => {
    const token = validToken(request.body.token);
    if (token) await accounts.verifyRecoveryMailbox(token);
    page(request, response, { notice: messages.recoveryMailboxResult });
  });

  router.post("/verify-email-change", throttle("verify-email-change"), async (request, response) => {
    const token = validToken(request.body.token);
    if (token) {
      const id = await accounts.verifyEmailChange(token, messages.emailChanged, messages.emailChangedNotice);
      if (id) deliverNotice(id);
    }
    page(request, response, { notice: messages.changeResult });
  });

  async function profilePlaces(country: string, region: string) {
    try {
      const options = await placeOptions(country, region);
      return options.countries.length ? options : undefined;
    } catch {
      return undefined;
    }
  }

  type ProfilePlaces = Awaited<ReturnType<typeof profilePlaces>>;
  function locationName(fields: Pick<ProfileFields, "country" | "region">, options: ProfilePlaces) {
    if (!fields.country) return;
    const country = options?.selectedCountry?.name ?? fields.country;
    const region = options?.subdivisions.find(({ code }) => code === fields.region)?.name ?? fields.region;
    return [country, region].filter(Boolean).join(", ");
  }

  async function adminShortcuts(accountId: string) {
    if (!administration) return [];
    const { grants, reviews } = administration;
    let admins = await grants.adminGrants(accountId);
    let pending = { reviews: 0, disputes: 0 };
    if (reviews.authorized(admins)) {
      pending = await legacyClaims.pendingReviewsForOthers(accountId);
      // The queue read may have waited while a grant was revoked.
      admins = await grants.adminGrants(accountId);
    }
    return adminLinks.filter(link => link.shortcut && link.allowed(admins))
      .map(link => ({ path: link.path, title: link.title, pending: link.shortcut === "reviews" || link.shortcut === "disputes" ? pending[link.shortcut] : 0 }));
  }

  router.get("/account", async (request, response) => {
    const current = await currentProfile(request, response);
    if (!current) return;

    const shared = sharedProfile(current.profile);
    const { username, display_name, verified_email } = current.profile;
    const displayName = display_name ?? (username ? null : verified_email);
    const initials = (displayName ?? username ?? "").split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
    const location = shared.country && locationName(shared,
      await profilePlaces(shared.country, shared.region ?? ""));
    page(request, response, {
      shared, location, initials, username, displayName, launcherApps: services.launcherApps,
      pending: (await legacyClaims.assistanceStatus(current.id)).pending,
      accountId: current.id, adminLinks: await adminShortcuts(current.id),
      signs: current.profile.signwriting_name && signWritingName(current.profile.signwriting_name),
    });
  });

  function resumeInteraction(request: Request) {
    const uid = request.query.resume;
    return issuer && typeof uid === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(uid) ? uid : undefined;
  }
  function afterProfile(request: Request) {
    const uid = resumeInteraction(request);
    return uid && issuer ? issuer.pathFor("resume", { uid }) : base + "/account";
  }
  async function editProfile(request: Request, response: Response, fields: ProfileFields,
    current: NonNullable<Awaited<ReturnType<typeof currentProfile>>>,
    options: ProfilePlaces, { error, preview, linkLegacy }: { error?: string; preview?: boolean; linkLegacy?: boolean } = {}) {
    const languageRows = [...fields.preferred_sign_languages];
    if (!languageRows.length || (request.body?.action === "addSign" && languageRows.length < signLanguageCodes.length)) {
      languageRows.push("");
    }
    const shared = preview ? sharedProfile(fields) : undefined;
    page(request, response, {
      shared, location: shared && locationName(shared, options),
      ...await profiles.handleChoices(current.id), activeHandle: current.profile.username,
      ...options, languageRows, signLanguageCodes, fields, onboarding: !current.profile.profile_completed, error, linkLegacy, resume: resumeInteraction(request),
      locationProblem: options ? undefined : messages.locationUnavailable,
      region: options?.selection.valid ? options.selection.region : undefined,
    });
  }

  const savedCookie = "__Host-login-profile-saved";
  function savedMarker(request: Request) {
    return digest("profile-saved:" + browserToken(request, sessionCookie)).toString("hex");
  }

  router.get("/profile", async (request, response) => {
    const current = await currentProfile(request, response);
    if (!current) return;
    const { profile } = current;
    const options = await profilePlaces(profile.country ?? "", profile.region ?? "");
    if (profile.profile_completed && request.query.edit !== "1") {
      const saved = browserToken(request, savedCookie) === savedMarker(request);
      if (saved) response.clearCookie(savedCookie, { secure: true, path: "/" });
      const shared = sharedProfile(profile);
      return page(request, response, {
        title: messages.profileLanguages, summary: true, saved, fields: profile,
        savedLocation: locationName(profile, options),
        shared, location: locationName(shared, options),
        signs: profile.signwriting_name && signWritingName(profile.signwriting_name),
      });
    }
    return editProfile(request, response, profile, current, options?.selection.valid ? options : undefined);
  });
  router.post("/profile", async (request, response) => {
    const current = await currentProfile(request, response);
    if (!current) return;
    const onboarding = !current.profile.profile_completed;
    const { action } = request.body;
    if (action === "skip" && onboarding) {
      await profiles.skip(current.id);
      return response.redirect(303, afterProfile(request));
    }

    const fields = profileInput(request.body);
    const choosingHandle = typeof action === "string" && action.startsWith("handle:");
    if (fields && choosingHandle) fields.username = action.slice("handle:".length);
    const redisplay = choosingHandle || action === "country" || action === "language" || action === "addSign" || action === "cancelSign";
    if (!fields || (action !== "save" && action !== "preview" && !redisplay)) {
      return page(request, response.status(422), { problem: messages.invalidRequest });
    }
    const locationSubmitted = Object.hasOwn(request.body, "country") || Object.hasOwn(request.body, "region");
    const { profile } = current;
    const country = locationSubmitted ? fields.country : profile.country ?? "";
    const region = locationSubmitted ? fields.region : profile.region ?? "";
    const places = await profilePlaces(country, region);
    // An unresolved stored code must never become a blank picker value on resubmission.
    const unchanged = country === (profile.country ?? "") && region === (profile.region ?? "");
    const options = unchanged && !places?.selection.valid ? undefined : places;
    const selection = options?.selection;
    const submitted = fields.preferred_sign_languages;
    fields.preferred_sign_languages = submitted.filter(code =>
      signLanguageCodes.includes(code) || profile.preferred_sign_languages.includes(code));
    if (fields.preferred_sign_languages.length !== submitted.length) {
      return editProfile(request, response.status(422), fields, current, options, { error: messages.invalidSignLanguages });
    }
    if (!options && (action === "country" || (!unchanged && (country || region)))) {
      return editProfile(request, response.status(503), fields, current, options);
    }

    const placeError = selection && placeSelectionError(selection, messages);
    if (redisplay) {
      const invalidCountry = selection?.valid === false && selection.field === "country";
      return editProfile(request, response.status(invalidCountry ? 422 : 200), fields, current, options,
        { error: invalidCountry ? placeError : undefined });
    }

    let error = locationSubmitted ? placeError : undefined;
    if (!error) {
      const invalid = profileError(fields);
      if (invalid) {
        error = messages[invalid];
      } else if (action === "preview") {
        const place = options ? { country, region } : { country: profile.country, region: profile.region };
        return editProfile(request, response, { ...fields, ...place }, current, options, { preview: true });
      } else {
        const failure = await profiles.save(current, {
          ...fields,
          username: fields.username.toLowerCase() || null,
          display_name: fields.display_name || null,
          signwriting_name: fields.signwriting_name || null,
          country: country || null,
          region: region || null,
        }, locationSubmitted && !!options);
        if (failure === "stale") return response.redirect(303, signInPath(base, request.path));
        if (failure) return editProfile(request, response.status(422), fields, current, options, {
          error: messages[failure === "unclaimedCollision" ? "handleCollision" : failure],
          linkLegacy: failure === "historicalHandle" || failure === "unclaimedCollision",
        });
        if (onboarding || resumeInteraction(request)) return response.redirect(303, afterProfile(request));
        response.cookie(savedCookie, savedMarker(request), {
          secure: true, httpOnly: true, sameSite: "strict", path: "/", maxAge: 30_000,
        });
        return response.redirect(303, base + "/profile");
      }
    }
    return editProfile(request, response.status(422), fields, current, options, { error });
  });
  const activity = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "long", timeZone: "UTC" });
  const sessionsPage: RequestHandler = async (request, response) => {
    const token = browserToken(request, sessionCookie);
    const id = token && await accounts.session(token);
    const signInAgain = () => response.redirect(303, signInPath(base, request.path));
    if (!id) return signInAgain();
    const submit = request.method === "POST";
    const reference = uuid(submit ? request.body.end : request.query.end);
    const denied = () => page(request, response.status(403), { problem: messages.invalidRequest });
    if (submit && (!reference || !await accounts.revokeOtherSession(token, id, reference, !!issuer))) return denied();

    const sessions = await accounts.activeSessions(token, id);
    if (!sessions) return signInAgain();
    const [current, ...others] = sessions.map(({ reference, device, last_activity }) => ({
      reference, device, time: last_activity.toISOString(), activity: activity.format(last_activity),
    }));
    if (!submit && request.query.end !== undefined) {
      const selected = others.find(other => other.reference === reference);
      if (!selected) return denied();
      return page(request, response, { selected, localeQuery: "?end=" + selected.reference });
    }
    page(request, response, { current, others, notice: submit && messages.deviceSignedOut });
  };
  router.get("/sessions", sessionsPage);
  router.post("/sessions", sessionsPage);

  router.get("/logout", async (request, response) => {
    if (await currentProfile(request, response)) page(request, response);
  });
  router.post("/logout", async (request, response) => {
    const token = browserToken(request, sessionCookie);
    if (token) await accounts.signOut(token, !!issuer);
    response.clearCookie(sessionCookie, { path: "/", secure: true });
    response.redirect(303, base + "/signed-out");
  });
  const failure: ErrorRequestHandler = (error, request, response, _next) => {
    if (error instanceof errors.SessionNotFound) {
      if (accountPath(request) !== "/reset-password") return rejectInteraction(response, 400);
      delete response.locals.partnerFlow;
      return unusableReset(request, response);
    }
    if (error.type === "entity.too.large" || error.type === "parameters.too.many") {
      return page(request, response.status(413), { problem: messages.accountFormTooLarge });
    }
    page(request, response.status(503), { problem: messages.accountUnavailable });
  };
  router.use(failure);
  return routesWithPartner.use(router);
}
