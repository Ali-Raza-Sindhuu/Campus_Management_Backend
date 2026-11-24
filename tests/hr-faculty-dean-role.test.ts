import { describe, expect, it } from 'vitest';
import {
  canonicalHrRoleName,
  HR_ROLES,
  ROLE_PERMISSIONS,
  STAFF_LOGIN_ROLES,
} from '../src/constants/hrPermissions.js';

describe('faculty dean role mapping', () => {
  it('uses the Dean approval permissions and canonical scope for FACULTY_DEAN', () => {
    expect(canonicalHrRoleName('FACULTY_DEAN')).toBe('DEAN');
    expect(canonicalHrRoleName('faculty_dean')).toBe('DEAN');
    expect(ROLE_PERMISSIONS.FACULTY_DEAN).toBe(ROLE_PERMISSIONS.DEAN);
    expect(HR_ROLES).toContain('FACULTY_DEAN');
    expect(STAFF_LOGIN_ROLES).toContain('FACULTY_DEAN');
  });
});
