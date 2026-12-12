import { urlencoded } from "express";
import { handlePattern, reservedHandles, type ProfileFields } from "../accounts/profiles.js";
import metadata from "./locales.json" with { type: "json" };
import { signWritingName } from "./signwriting-name.js";

// Percent encoding can expand otherwise valid multilingual fields past the standard form limit.
export const parseProfileForm = urlencoded({ extended: false, limit: "12kb" });

export function profileInput(body: Record<string, unknown>) {
  const { username = "", display_name = "", signwriting_name = "", preferred_locale = "",
    preferred_sign_languages = "", country = "", region = "" } = body;
  if (typeof username !== "string" || typeof display_name !== "string" ||
      typeof signwriting_name !== "string" || typeof preferred_locale !== "string" ||
      typeof preferred_sign_languages !== "string" || typeof country !== "string" || typeof region !== "string") {
    return;
  }
  return {
    username,
    display_name: display_name.trim(),
    signwriting_name: signwriting_name.trim(),
    preferred_locale,
    preferred_sign_languages: [...new Set(preferred_sign_languages.split(",").map(name => name.trim()).filter(Boolean))],
    country,
    region,
    share_display_name: body.share_display_name === "yes",
    share_sign_languages: body.share_sign_languages === "yes",
    share_location: body.share_location === "yes",
  };
}

export function profileError(fields: ProfileFields) {
  const { username, display_name, signwriting_name, preferred_locale, preferred_sign_languages } = fields;
  if (username && !handlePattern.test(username)) return "invalidHandle";
  if (username && reservedHandles.has(username.toLowerCase())) return "reservedHandle";
  if (display_name && (display_name.includes("\0") || Array.from(display_name).length > 80)) return "profileNameInvalid";
  if (signwriting_name && (signwriting_name.length > 512 || !signWritingName(signwriting_name))) return "invalidSignName";
  if (!metadata.locales.some(({ bcp47 }) => bcp47 === preferred_locale)) return "invalidProfileLocale";
  const languages = preferred_sign_languages.join(", ");
  if (languages.length > 240 || languages.includes("\0")) return "invalidSignLanguages";
}
