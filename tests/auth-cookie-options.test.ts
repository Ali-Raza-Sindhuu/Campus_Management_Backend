import { describe, expect, it } from 'vitest';
import { authSessionCookieOptions } from '../src/lib/authSessionCookieOptions.js';

describe('auth session cookie options', () => {
  it('allows the production frontend to send API session cookies cross-site over HTTPS', () => {
    expect(authSessionCookieOptions(true)).toMatchObject({
      httpOnly: true,
      sameSite: 'none',
      secure: true,
    });
  });

  it('keeps local development cookies compatible with HTTP', () => {
    expect(authSessionCookieOptions(false)).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
    });
  });
});
