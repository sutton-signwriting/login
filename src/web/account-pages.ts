import { Router, type Request, type RequestHandler, type Response, type ErrorRequestHandler } from "express";
import { Accounts, canonicalEmail, sessionLifetime, type AccountAction } from "../accounts/accounts.js";
import { sharedProfile, type ProfileFields, type Profiles } from "../accounts/profiles.js";
import { placeSelectionError, type localizedPlaceOptions } from "./place-options.js";
import { parseProfileForm, profileError, profileInput } from "./profile-form.js";
import { signWritingName } from "./signwriting-name.js";
import type { SendMail } from "../accounts/mail.js";
import type english from "./messages/en.json";
import { browserToken, formToken, hasValidFormToken, parseForm, tokenPattern } from "./form-protection.js";

type Render = (fields: Record<string, unknown>) => string;
const sessionCookie = "__Host-login-session";

export function accountPages(locale: string, messages: typeof english, render: Render,
  accounts: Accounts, profiles: Profiles, placeOptions: ReturnType<typeof localizedPlaceOptions>,
  origin: string | undefined, sendMail: SendMail) {
  const base = "/" + locale;
  const router = Router();
  const routes = ["/signup", "/login", "/verify", "/account", "/logout"];
  function page(request: Request, response: Response, fields: Record<string, unknown> = {}) {
    response.send(render({ pagePath: request.path.toLowerCase().replace(/\/$/, ""), csrf: formToken(request, response), ...fields }));
  }

  router.all([...routes, "/profile"], (_request, response, next) => {
    response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    next();
  });
  const requireFormToken: RequestHandler = (request, response, next) => {
    if (!hasValidFormToken(request)) {
      return page(request, response.status(403), { problem: messages.invalidRequest });
    }
    next();
  };
  router.post(routes, parseForm, requireFormToken);
  router.post("/profile", parseProfileForm, requireFormToken);

  function throttle(action: AccountAction): RequestHandler {
    return async (request, response, next) => {
      if (!await accounts.allowAttempt(action, request.ip ?? "", request.body.email, request.body.token)) {
        return page(request, response.status(429), { problem: messages.tooManyAttempts });
      }
      next();
    };
  }
  router.get(["/signup", "/login"], (request, response) => page(request, response));
  router.post("/signup", throttle("signup"), async (request, response) => {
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
  router.post("/verify", throttle("verify"), async (request, response) => {
    const { token, password } = request.body;
    if (typeof token === "string" && tokenPattern.test(token) && typeof password === "string" && password) {
      await accounts.verifyRegistration(token, password);
    }
    page(request, response, { notice: messages.verifyResult });
  });

  router.post("/login", throttle("login"), async (request, response) => {
    const email = canonicalEmail(request.body.email);
    const password = request.body.password;
    const token = email && typeof password === "string" && password && await accounts.signIn(email, password);
    if (!token) return page(request, response.status(401), { email, error: messages.signInFailed });
    response.cookie(sessionCookie, token, {
      httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: sessionLifetime,
    });
    response.redirect(303, base + "/account");
  });
  async function currentProfile(request: Request, response: Response) {
    const token = browserToken(request, sessionCookie);
    const id = token && await accounts.session(token);
    const profile = id ? await profiles.get(id) : undefined;
    if (id && profile) return { id, profile };
    response.redirect(303, base + "/login");
  }

  async function profilePlaces(country: string, region: string) {
    try {
      return await placeOptions(country, region);
    } catch {
      return undefined;
    }
  }

  router.get("/account", async (request, response) => {
    const current = await currentProfile(request, response);
    if (!current) return;
    if (!current.profile.profile_completed) return response.redirect(303, base + "/profile");

    const shared = sharedProfile(current.profile);
    let location;
    if (shared.country) {
      const options = await profilePlaces(shared.country, shared.region ?? "");
      const country = options?.selectedCountry?.name ?? shared.country;
      const region = options?.subdivisions.find(({ code }) => code === shared.region)?.name ?? shared.region;
      location = [country, region].filter(Boolean).join(", ");
    }
    page(request, response, {
      shared, location, username: current.profile.username,
      signs: current.profile.signwriting_name && signWritingName(current.profile.signwriting_name),
    });
  });

  function editProfile(request: Request, response: Response, fields: ProfileFields, onboarding: boolean,
    options: Awaited<ReturnType<typeof profilePlaces>>, error?: string) {
    page(request, response, {
      ...options, fields, onboarding, error,
      locationProblem: options ? undefined : messages.locationUnavailable,
      region: options?.selection.valid ? options.selection.region : undefined,
    });
  }

  router.get("/profile", async (request, response) => {
    const current = await currentProfile(request, response);
    if (!current) return;
    const { profile } = current;
    const options = await profilePlaces(profile.country ?? "", profile.region ?? "");
    editProfile(request, response, profile, !profile.profile_completed, options);
  });
  router.post("/profile", async (request, response) => {
    const current = await currentProfile(request, response);
    if (!current) return;
    const onboarding = !current.profile.profile_completed;
    const { action } = request.body;
    if (action === "skip" && onboarding) {
      await profiles.skip(current.id);
      return response.redirect(303, base + "/account");
    }

    const fields = profileInput(request.body);
    if (!fields || (action !== "save" && action !== "country")) {
      return page(request, response.status(422), { problem: messages.invalidRequest });
    }
    const locationSubmitted = Object.hasOwn(request.body, "country") || Object.hasOwn(request.body, "region");
    const { profile } = current;
    const country = locationSubmitted ? fields.country : profile.country ?? "";
    const region = locationSubmitted ? fields.region : profile.region ?? "";
    const options = await profilePlaces(country, region);
    const selection = options?.selection;
    if (!options && (action === "country" || (locationSubmitted && (country || region)))) {
      return editProfile(request, response.status(503), fields, onboarding, options);
    }

    const placeError = selection && placeSelectionError(selection, messages);
    if (action === "country") {
      const invalidCountry = selection?.valid === false && selection.field === "country";
      return editProfile(request, response.status(invalidCountry ? 422 : 200), fields, onboarding, options,
        invalidCountry ? placeError : undefined);
    }

    let error = locationSubmitted ? placeError : undefined;
    if (!error) {
      const invalid = profileError(fields);
      if (invalid) {
        error = messages[invalid];
      } else if (await profiles.save(current.id, {
        ...fields,
        username: fields.username.toLowerCase() || null,
        display_name: fields.display_name || null,
        signwriting_name: fields.signwriting_name || null,
        country: country || null,
        region: region || null,
      }, locationSubmitted)) {
        return response.redirect(303, base + "/account");
      } else {
        error = messages.handleInUse;
      }
    }
    editProfile(request, response.status(422), fields, onboarding, options, error);
  });
  router.post("/logout", async (request, response) => {
    const token = browserToken(request, sessionCookie);
    if (token) await accounts.signOut(token);
    response.clearCookie(sessionCookie, { path: "/", secure: true });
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
