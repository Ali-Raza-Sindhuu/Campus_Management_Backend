export function authSessionCookieOptions(isProduction: boolean) {
  return {
    httpOnly: true,
    sameSite: isProduction ? ('none' as const) : ('lax' as const),
    secure: isProduction,
    maxAge: 8 * 60 * 60 * 1000,
  };
}
