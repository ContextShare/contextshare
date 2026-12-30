export type AuthFailure = { error: string; code: string; status: number };

export function authFailure<S extends number, C extends string, M extends string>(status: S, code: C, error: M) {
  return { error, code, status } as const;
}

/** Match the exact scheme. Credential verification owns the remaining bytes, including an empty value. */
export function bearerToken(header: string | null, area: string) {
  if (!header?.startsWith('Bearer ')) return authFailure(401, 'UNAUTHORIZED',
    `${area} / bearer header validation - missing or invalid authorization header`);
  return header.substring(7);
}
