// OIDC timestamps and durations are in seconds.
const hour = 3600;
export const defaultLimits = { absolute: 8 * hour, idle: 2 * hour } as const;
export const rememberedLimits = { absolute: 7 * 24 * hour, idle: 24 * hour } as const;
export const rememberScope = "remember_session";

export interface ApplicationSession {
  signedInAt: number;
  lastActivity: number;
  remembered: boolean;
}

// Application access and background renewal must consult the same stored timestamps.
export function sessionDeadline(session: ApplicationSession) {
  const limits = session.remembered ? rememberedLimits : defaultLimits;
  return Math.min(session.signedInAt + limits.absolute, session.lastActivity + limits.idle);
}

export const recentAuthenticationAge = 900;

export function hasRecentAuthentication(authTime: unknown, now: number): boolean {
  return typeof authTime === "number" && Number.isSafeInteger(authTime)
    && authTime <= now && now - authTime <= recentAuthenticationAge;
}
