/** The choice is scoped to one OIDC sign-in. A fixed session has no renewal. */
export const REMEMBER_HOURS = [12, 24, 48, 72] as const;
export type RememberHours = typeof REMEMBER_HOURS[number] | 0;
export const HOUR_MS = 60 * 60 * 1000;
export const ABSOLUTE_TTL_MS = 30 * 24 * HOUR_MS;

export function rememberHours(value: unknown): RememberHours {
  return REMEMBER_HOURS.find(hours => value === hours) ?? 0;
}

/** The submitted preference must be explicit and unambiguous. */
export function loginPreference(form: URLSearchParams): RememberHours | null {
  const choices = form.getAll('remember_hours');
  if (!choices.length || (choices.length === 1 && choices[0] === '0')) return 0;
  if (choices.length !== 1) return null;
  return REMEMBER_HOURS.find(hours => choices[0] === String(hours)) ?? null;
}

/** Store only a coarse display hint. The user agent never verifies a device. */
export function browserLabel(agent?: string | null) {
  const ua = agent?.slice(0, 1024) || '';
  const browser = /Edg(?:A|iOS)?\//.test(ua) ? 'Edge'
    : /(?:Firefox|FxiOS)\//.test(ua) ? 'Firefox'
    : /(?:Chrome|CriOS)\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const platform = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
    : /Windows NT/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS'
    : /Linux/.test(ua) ? 'Linux' : null;
  return platform ? `${browser} on ${platform}` : browser;
}
