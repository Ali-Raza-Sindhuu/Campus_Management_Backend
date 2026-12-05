import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import { compare, hash } from 'bcryptjs';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { config } from '../../../../config/env.js';
import { AdmissionAccount, Role, StudentProfile, User } from '../../../../models/index.js';
import { isValidPassword } from '../../../../lib/passwordPolicy.js';
import { AdmissionApplicant } from '../models/admissionApplications.js';
import {
  ApplicantAuthOtp,
  ApplicantAuthProfile,
  ApplicantAuthSession,
  ApplicantMessageOutbox,
  type ApplicantPersonalData,
} from '../models/applicantAuth.js';
import { queueAdmissionEmail } from '../../notifications/services/admissionEmailService.js';
import { AdmissionConsentRecord } from '../../student-records/models/admissionCommunications.js';
import {
  isApplicantOtpUsable,
  nextApplicantLoginFailure,
  normalizeApplicantNationalId,
} from './applicantAuthPolicy.js';

const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const otpLifetimeMs = 10 * 60 * 1000;
const otpResendCooldownMs = 60 * 1000;
const sessionHash = (token: string) => createHash('sha256').update(token).digest('hex');
const otpHash = (accountId: number, purpose: string, channel: string, code: string) =>
  createHmac('sha256', config.applicant.otpSecret || config.payment.sandboxSecret)
    .update(`${accountId}:${purpose}:${channel}:${code}`)
    .digest('hex');
const dummyPasswordHash = hash('applicant-login-timing-placeholder', 12);

export class ApplicantAuthError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

async function queueOtp(input: {
  account: AdmissionAccount;
  code: string;
  channel: 'EMAIL' | 'PHONE';
  purpose: 'VERIFY' | 'RESET_PASSWORD';
  transaction: Transaction;
}): Promise<void> {
  const now = new Date();
  const existing = await ApplicantAuthOtp.findOne({
    where: { admissionAccountId: input.account.id, channel: input.channel, purpose: input.purpose, consumedAt: null },
    order: [['id', 'DESC']],
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (existing && now.getTime() - existing.lastSentAt.getTime() < otpResendCooldownMs) {
    throw new ApplicantAuthError(429, 'A verification code was sent recently. Try again shortly.');
  }
  const expiresAt = new Date(now.getTime() + otpLifetimeMs);
  if (existing) {
    await existing.update({
      codeHash: otpHash(input.account.id, input.purpose, input.channel, input.code),
      expiresAt,
      attempts: 0,
      lastSentAt: now,
    }, { transaction: input.transaction });
  } else {
    await ApplicantAuthOtp.create({
      admissionAccountId: input.account.id,
      channel: input.channel,
      purpose: input.purpose,
      codeHash: otpHash(input.account.id, input.purpose, input.channel, input.code),
      expiresAt,
      attempts: 0,
      consumedAt: null,
      lastSentAt: now,
    }, { transaction: input.transaction });
  }
  const eventKey = `applicant-otp:${input.account.id}:${input.purpose}:${input.channel}:${randomBytes(8).toString('hex')}`;
  const subject = input.purpose === 'VERIFY' ? 'Verify your applicant account' : 'Reset your applicant password';
  const body = `Your verification code is ${input.code}. It expires in 10 minutes.`;
  if (input.channel === 'EMAIL') {
    await queueAdmissionEmail({
      eventKey,
      recipient: input.account.email,
      subject,
      body,
      transaction: input.transaction,
    });
    return;
  }
  if (!input.account.phone) throw new ApplicantAuthError(422, 'A phone number is required for phone verification.');
  await ApplicantMessageOutbox.create({
    eventKey,
    channel: 'SMS',
    recipient: input.account.phone,
    body,
    status: 'PENDING',
    attempts: 0,
    lastError: null,
    nextAttemptAt: now,
    sentAt: null,
  }, { transaction: input.transaction });
}

async function linkVerifiedNationalId(account: AdmissionAccount, authProfile: ApplicantAuthProfile, transaction: Transaction): Promise<void> {
  if (!authProfile.nationalIdNumber || !authProfile.emailVerifiedAt || !authProfile.phoneVerifiedAt) return;
  const normalized = normalizeApplicantNationalId(authProfile.nationalIdNumber);
  if (!normalized) return;
  const alreadyLinked = await AdmissionApplicant.findOne({
    where: { admissionAccountId: account.id },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (alreadyLinked) return;
  const matches = await sequelize.query<{ id: number; admissionAccountId: number | null }>(
    `SELECT id, admission_account_id AS admissionAccountId
       FROM admission_applicants
      WHERE REPLACE(REPLACE(REPLACE(national_id_number, '-', ''), ' ', ''), '/', '') = :nationalId
      LIMIT 1 FOR UPDATE`,
    { replacements: { nationalId: normalized }, type: QueryTypes.SELECT, transaction },
  );
  const existing = matches[0];
  if (existing) {
    if (existing.admissionAccountId == null || existing.admissionAccountId === account.id) {
      await AdmissionApplicant.update(
        { admissionAccountId: account.id },
        { where: { id: existing.id }, transaction },
      );
    }
    return;
  }
  const emailOwner = await AdmissionApplicant.findOne({ where: { email: account.email }, transaction, lock: transaction.LOCK.UPDATE });
  if (emailOwner) return;
  await AdmissionApplicant.create({
    admissionAccountId: account.id,
    name: account.name,
    email: account.email,
    phone: account.phone,
    nationalIdNumber: authProfile.nationalIdNumber,
    dateOfBirth: authProfile.profileData?.dateOfBirth ?? null,
    gender: authProfile.profileData?.gender ?? null,
    nationality: authProfile.profileData?.nationality ?? null,
    address: authProfile.profileData?.address ?? null,
    guardianName: authProfile.profileData?.guardianName ?? null,
    guardianPhone: authProfile.profileData?.guardianPhone ?? null,
    guardianDetails: null,
    isMerged: false,
    mergedIntoApplicantId: null,
    createdBy: null,
    updatedBy: null,
  }, { transaction });
}

export async function registerApplicant(input: {
  email: string;
  phone: string;
  password: string;
  consent: boolean;
  name?: string;
  nationalIdNumber?: string;
}): Promise<{ account: AdmissionAccount; verificationRequired: true }> {
  if (!input.consent) throw new ApplicantAuthError(422, 'Consent is required.', [{ field: 'consent', message: 'Consent must be accepted.' }]);
  if (!isValidPassword(input.password)) throw new ApplicantAuthError(422, 'Password does not meet the password policy.', [{ field: 'password', message: 'Use at least 6 characters, one uppercase letter, and one special character.' }]);
  const email = normalizeEmail(input.email);
  const phone = input.phone.trim();
  const name = input.name?.trim() || email.split('@')[0] || 'Applicant';
  const nationalIdNumber = input.nationalIdNumber?.trim() || null;
  if (nationalIdNumber && !normalizeApplicantNationalId(nationalIdNumber)) {
    throw new ApplicantAuthError(422, 'Invalid national ID number.', [{ field: 'nationalIdNumber', message: 'Enter a valid national ID number.' }]);
  }
  return sequelize.transaction(async (transaction) => {
    const [role] = await Role.findOrCreate({ where: { name: 'STUDENT' }, transaction });
    const user = await User.create({
      name,
      email,
      phone,
      passwordHash: await hash(randomBytes(48).toString('hex'), 12),
      roleId: role.id,
      isActive: true,
    }, { transaction });
    await StudentProfile.create({ userId: user.id }, { transaction });
    const account = await AdmissionAccount.create({
      userId: user.id,
      name,
      email,
      phone,
      passwordHash: await hash(input.password, 12),
      accountStatus: 'ACTIVE',
    }, { transaction });
    await ApplicantAuthProfile.create({
      admissionAccountId: account.id,
      nationalIdNumber,
      consentAcceptedAt: new Date(),
      emailVerifiedAt: null,
      phoneVerifiedAt: null,
      failedLoginAttempts: 0,
      lockedUntil: null,
      deletionRequestedAt: null,
    }, { transaction });
    await AdmissionConsentRecord.create({
      admissionAccountId: account.id,
      purpose: 'ACCOUNT_TERMS',
      textVersion: 'applicant_registration_v1',
      consented: true,
      channel: 'WEB',
      capturedAt: new Date(),
    }, { transaction });
    await queueOtp({ account, code: String(randomInt(100000, 1000000)), channel: 'EMAIL', purpose: 'VERIFY', transaction });
    await queueOtp({ account, code: String(randomInt(100000, 1000000)), channel: 'PHONE', purpose: 'VERIFY', transaction });
    return { account, verificationRequired: true };
  });
}

export async function requestApplicantOtp(emailValue: string, channel: 'EMAIL' | 'PHONE', purpose: 'VERIFY' | 'RESET_PASSWORD'): Promise<void> {
  const email = normalizeEmail(emailValue);
  await sequelize.transaction(async (transaction) => {
    const account = await AdmissionAccount.findOne({ where: { email }, transaction, lock: transaction.LOCK.UPDATE });
    if (!account || account.accountStatus !== 'ACTIVE') return;
    const profile = await ApplicantAuthProfile.findByPk(account.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!profile) return;
    if (purpose === 'VERIFY' && (channel === 'EMAIL' ? profile.emailVerifiedAt : profile.phoneVerifiedAt)) return;
    try {
      await queueOtp({ account, code: String(randomInt(100000, 1000000)), channel, purpose, transaction });
    } catch (error) {
      if (error instanceof ApplicantAuthError && error.status === 429) return;
      throw error;
    }
  });
}

export async function verifyApplicantOtp(input: {
  email: string;
  channel: 'EMAIL' | 'PHONE';
  purpose: 'VERIFY' | 'RESET_PASSWORD';
  code: string;
}): Promise<boolean> {
  return sequelize.transaction(async (transaction) => {
    const account = await AdmissionAccount.findOne({
      where: { email: normalizeEmail(input.email), accountStatus: 'ACTIVE' },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!account) return false;
    const profile = await ApplicantAuthProfile.findByPk(account.id, { transaction, lock: transaction.LOCK.UPDATE });
    const otp = await ApplicantAuthOtp.findOne({
      where: { admissionAccountId: account.id, channel: input.channel, purpose: input.purpose, consumedAt: null },
      order: [['id', 'DESC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!profile || !otp || !isApplicantOtpUsable(otp)) return false;
    const matches = otpHash(account.id, input.purpose, input.channel, input.code) === otp.codeHash;
    if (!matches) {
      await otp.update({ attempts: otp.attempts + 1 }, { transaction });
      return false;
    }
    const now = new Date();
    await otp.update({ consumedAt: now }, { transaction });
    if (input.purpose === 'VERIFY') {
      await profile.update(input.channel === 'EMAIL' ? { emailVerifiedAt: now } : { phoneVerifiedAt: now }, { transaction });
      await linkVerifiedNationalId(account, profile, transaction);
    }
    return true;
  });
}

export async function authenticateApplicant(emailValue: string, password: string): Promise<AdmissionAccount | null> {
  const email = normalizeEmail(emailValue);
  return sequelize.transaction(async (transaction) => {
    const account = await AdmissionAccount.findOne({ where: { email }, transaction, lock: transaction.LOCK.UPDATE });
    if (!account || account.accountStatus !== 'ACTIVE') {
      await compare(password, await dummyPasswordHash);
      return null;
    }
    const profile = await ApplicantAuthProfile.findByPk(account.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!profile || (profile.lockedUntil && profile.lockedUntil > new Date())) {
      await compare(password, account.passwordHash);
      return null;
    }
    if (!(await compare(password, account.passwordHash))) {
      await profile.update(nextApplicantLoginFailure(profile.failedLoginAttempts), { transaction });
      return null;
    }
    if (!profile.emailVerifiedAt || !profile.phoneVerifiedAt) return null;
    await profile.update({ failedLoginAttempts: 0, lockedUntil: null }, { transaction });
    await User.update({ lastLoginAt: new Date() }, { where: { id: account.userId }, transaction });
    return account;
  });
}

export async function createApplicantSession(admissionAccountId: number, transaction?: Transaction): Promise<string> {
  const token = randomBytes(32).toString('hex');
  await ApplicantAuthSession.destroy({ where: { expiresAt: { [Op.lte]: new Date() } }, transaction });
  await ApplicantAuthSession.create({
    id: sessionHash(token),
    admissionAccountId,
    expiresAt: new Date(Date.now() + sessionLifetimeMs),
  }, { transaction });
  return token;
}

export async function getApplicantSessionAccountId(token: string | undefined): Promise<number | undefined> {
  if (!token) return undefined;
  const session = await ApplicantAuthSession.findByPk(sessionHash(token));
  if (!session) return undefined;
  if (session.expiresAt <= new Date()) {
    await session.destroy();
    return undefined;
  }
  return session.admissionAccountId;
}

export async function removeApplicantSession(token: string | undefined): Promise<void> {
  if (token) await ApplicantAuthSession.destroy({ where: { id: sessionHash(token) } });
}

export async function refreshApplicantSession(token: string | undefined): Promise<{ accountId: number; token: string } | null> {
  if (!token) return null;
  return sequelize.transaction(async (transaction) => {
    const session = await ApplicantAuthSession.findByPk(sessionHash(token), { transaction, lock: transaction.LOCK.UPDATE });
    if (!session || session.expiresAt <= new Date()) return null;
    const accountId = session.admissionAccountId;
    const [account, profile] = await Promise.all([
      AdmissionAccount.findByPk(accountId, { transaction, lock: transaction.LOCK.UPDATE }),
      ApplicantAuthProfile.findByPk(accountId, { transaction, lock: transaction.LOCK.UPDATE }),
    ]);
    if (!account || account.accountStatus !== 'ACTIVE' || !profile?.emailVerifiedAt || !profile.phoneVerifiedAt) {
      await session.destroy({ transaction });
      return null;
    }
    await session.destroy({ transaction });
    const nextToken = await createApplicantSession(accountId, transaction);
    return { accountId, token: nextToken };
  });
}

export async function changeApplicantPassword(accountId: number, currentPassword: string, newPassword: string): Promise<string> {
  if (!isValidPassword(newPassword)) {
    throw new ApplicantAuthError(422, 'Password does not meet the password policy.', [{ field: 'newPassword', message: 'Use at least 6 characters, one uppercase letter, and one special character.' }]);
  }
  return sequelize.transaction(async (transaction) => {
    const account = await AdmissionAccount.findByPk(accountId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!account || !(await compare(currentPassword, account.passwordHash))) {
      throw new ApplicantAuthError(422, 'Current password is incorrect.', [{ field: 'currentPassword', message: 'Current password is incorrect.' }]);
    }
    await account.update({ passwordHash: await hash(newPassword, 12) }, { transaction });
    await ApplicantAuthSession.destroy({ where: { admissionAccountId: accountId }, transaction });
    return createApplicantSession(accountId, transaction);
  });
}

export async function resetApplicantPassword(email: string, code: string, newPassword: string): Promise<boolean> {
  if (!isValidPassword(newPassword)) {
    throw new ApplicantAuthError(422, 'Password does not meet the password policy.', [{ field: 'newPassword', message: 'Use at least 6 characters, one uppercase letter, and one special character.' }]);
  }
  return sequelize.transaction(async (transaction) => {
    const account = await AdmissionAccount.findOne({ where: { email: normalizeEmail(email), accountStatus: 'ACTIVE' }, transaction, lock: transaction.LOCK.UPDATE });
    if (!account) return false;
    const otp = await ApplicantAuthOtp.findOne({
      where: { admissionAccountId: account.id, purpose: 'RESET_PASSWORD', channel: 'EMAIL', consumedAt: null },
      order: [['id', 'DESC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!otp || !isApplicantOtpUsable(otp)) return false;
    if (otpHash(account.id, 'RESET_PASSWORD', 'EMAIL', code) !== otp.codeHash) {
      await otp.update({ attempts: otp.attempts + 1 }, { transaction });
      return false;
    }
    await otp.update({ consumedAt: new Date() }, { transaction });
    await account.update({ passwordHash: await hash(newPassword, 12) }, { transaction });
    await ApplicantAuthSession.destroy({ where: { admissionAccountId: account.id }, transaction });
    return true;
  });
}

export async function applicantAuthProfile(accountId: number) {
  const [account, authProfile, applicant] = await Promise.all([
    AdmissionAccount.findByPk(accountId, { attributes: ['id', 'name', 'email', 'phone'] }),
    ApplicantAuthProfile.findByPk(accountId),
    AdmissionApplicant.findOne({ where: { admissionAccountId: accountId } }),
  ]);
  if (!account || !authProfile) throw new ApplicantAuthError(404, 'Applicant account not found.');
  const personalData = applicant ? {
    dateOfBirth: applicant.dateOfBirth,
    gender: applicant.gender,
    nationality: applicant.nationality,
    address: applicant.address,
    guardianName: applicant.guardianName,
    guardianPhone: applicant.guardianPhone,
  } : authProfile.profileData ?? {};
  return {
    account: { id: account.id, name: account.name, email: account.email, phone: account.phone },
    profile: applicant ? {
      nationalIdNumber: applicant.nationalIdNumber,
      dateOfBirth: applicant.dateOfBirth,
      gender: applicant.gender,
      nationality: applicant.nationality,
      address: applicant.address,
      guardianName: applicant.guardianName,
      guardianPhone: applicant.guardianPhone,
    } : { nationalIdNumber: authProfile.nationalIdNumber, ...personalData },
    verification: { emailVerified: Boolean(authProfile.emailVerifiedAt), phoneVerified: Boolean(authProfile.phoneVerifiedAt) },
  };
}

export async function updateApplicantProfile(accountId: number, input: {
  name?: string;
  phone?: string;
  nationalIdNumber?: string;
  dateOfBirth?: string | null;
  gender?: string | null;
  nationality?: string | null;
  address?: string | null;
  guardianName?: string | null;
  guardianPhone?: string | null;
}): Promise<{ profile: Awaited<ReturnType<typeof applicantAuthProfile>>; phoneVerificationRequired: boolean }> {
  const phone = input.phone?.trim();
  const nationalIdNumber = input.nationalIdNumber?.trim();
  return sequelize.transaction(async (transaction) => {
    const account = await AdmissionAccount.findByPk(accountId, { transaction, lock: transaction.LOCK.UPDATE });
    const authProfile = await ApplicantAuthProfile.findByPk(accountId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!account || !authProfile) throw new ApplicantAuthError(404, 'Applicant account not found.');
    if (nationalIdNumber) {
      const normalized = normalizeApplicantNationalId(nationalIdNumber);
      if (!normalized) throw new ApplicantAuthError(422, 'Invalid national ID number.', [{ field: 'nationalIdNumber', message: 'Enter a valid national ID number.' }]);
      const currentApplicant = await AdmissionApplicant.findOne({ where: { admissionAccountId: accountId }, transaction, lock: transaction.LOCK.UPDATE });
      if (currentApplicant && normalizeApplicantNationalId(currentApplicant.nationalIdNumber) !== normalized) {
        throw new ApplicantAuthError(409, 'National ID cannot be changed after applicant identity is linked.');
      }
      const matches = await sequelize.query<{ id: number; admissionAccountId: number | null }>(
        `SELECT id, admission_account_id AS admissionAccountId FROM admission_applicants
          WHERE REPLACE(REPLACE(REPLACE(national_id_number, '-', ''), ' ', ''), '/', '') = :nationalId
          LIMIT 1 FOR UPDATE`,
        { replacements: { nationalId: normalized }, type: QueryTypes.SELECT, transaction },
      );
      if (matches[0] && matches[0].admissionAccountId !== accountId) {
        throw new ApplicantAuthError(409, 'National ID is already associated with another applicant account.');
      }
      await authProfile.update({ nationalIdNumber }, { transaction });
    }
    const phoneChanged = Boolean(phone && phone !== account.phone);
    await account.update({
      ...(input.name ? { name: input.name.trim() } : {}),
      ...(phone ? { phone } : {}),
    }, { transaction });
    await User.update({
      ...(input.name ? { name: input.name.trim() } : {}),
      ...(phone ? { phone } : {}),
    }, { where: { id: account.userId }, transaction });
    if (phoneChanged) await authProfile.update({ phoneVerifiedAt: null }, { transaction });
    const profileData: ApplicantPersonalData = { ...(authProfile.profileData ?? {}) };
    for (const key of ['dateOfBirth', 'gender', 'nationality', 'address', 'guardianName', 'guardianPhone'] as const) {
      if (input[key] !== undefined) profileData[key] = input[key];
    }
    if (Object.keys(profileData).length > 0) await authProfile.update({ profileData }, { transaction });
    const applicant = await AdmissionApplicant.findOne({ where: { admissionAccountId: accountId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!applicant && nationalIdNumber && authProfile.emailVerifiedAt && authProfile.phoneVerifiedAt) {
      await linkVerifiedNationalId(account, authProfile, transaction);
    }
    const linkedApplicant = applicant ?? await AdmissionApplicant.findOne({ where: { admissionAccountId: accountId }, transaction, lock: transaction.LOCK.UPDATE });
    if (linkedApplicant) {
      await linkedApplicant.update({
        ...(input.name ? { name: account.name } : {}),
        phone: account.phone,
        ...(nationalIdNumber ? { nationalIdNumber } : {}),
        ...(input.dateOfBirth !== undefined ? { dateOfBirth: input.dateOfBirth } : {}),
        ...(input.gender !== undefined ? { gender: input.gender } : {}),
        ...(input.nationality !== undefined ? { nationality: input.nationality } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.guardianName !== undefined ? { guardianName: input.guardianName } : {}),
        ...(input.guardianPhone !== undefined ? { guardianPhone: input.guardianPhone } : {}),
      }, { transaction });
    }
    if (phoneChanged) {
      await queueOtp({ account, code: String(randomInt(100000, 1000000)), channel: 'PHONE', purpose: 'VERIFY', transaction });
    }
    return { profile: await applicantAuthProfile(accountId), phoneVerificationRequired: phoneChanged };
  });
}

export async function requestApplicantDeletion(accountId: number): Promise<void> {
  const profile = await ApplicantAuthProfile.findByPk(accountId);
  if (!profile) throw new ApplicantAuthError(404, 'Applicant account not found.');
  await profile.update({ deletionRequestedAt: new Date() });
}
