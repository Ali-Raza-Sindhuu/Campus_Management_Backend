import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { parseJsonAttribute } from '../../../../db/jsonAttribute.js';

export interface ApplicantPersonalData {
  dateOfBirth?: string | null;
  gender?: string | null;
  nationality?: string | null;
  address?: string | null;
  guardianName?: string | null;
  guardianPhone?: string | null;
  notificationPreferences?: {
    emailEnabled?: boolean;
    inAppEnabled?: boolean;
    smsEnabled?: boolean;
    whatsappEnabled?: boolean;
  };
}

export class ApplicantAuthProfile extends Model {
  declare admissionAccountId: number;
  declare nationalIdNumber: string | null;
  declare profileData: ApplicantPersonalData | null;
  declare consentAcceptedAt: Date;
  declare emailVerifiedAt: Date | null;
  declare phoneVerifiedAt: Date | null;
  declare failedLoginAttempts: number;
  declare lockedUntil: Date | null;
  declare deletionRequestedAt: Date | null;
}

ApplicantAuthProfile.init({
  admissionAccountId: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, field: 'admission_account_id' },
  nationalIdNumber: { type: DataTypes.STRING(30), allowNull: true, unique: true, field: 'national_id_number' },
  profileData: { type: DataTypes.JSON, allowNull: true, field: 'profile_data', get() { return parseJsonAttribute<ApplicantPersonalData>(this.getDataValue('profileData')); } },
  consentAcceptedAt: { type: DataTypes.DATE, allowNull: false, field: 'consent_accepted_at' },
  emailVerifiedAt: { type: DataTypes.DATE, allowNull: true, field: 'email_verified_at' },
  phoneVerifiedAt: { type: DataTypes.DATE, allowNull: true, field: 'phone_verified_at' },
  failedLoginAttempts: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'failed_login_attempts' },
  lockedUntil: { type: DataTypes.DATE, allowNull: true, field: 'locked_until' },
  deletionRequestedAt: { type: DataTypes.DATE, allowNull: true, field: 'deletion_requested_at' },
}, { sequelize, tableName: 'applicant_auth_profiles', underscored: true });

export class ApplicantAuthSession extends Model {
  declare id: string;
  declare admissionAccountId: number;
  declare expiresAt: Date;
}

ApplicantAuthSession.init({
  id: { type: DataTypes.STRING(64), primaryKey: true },
  admissionAccountId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'admission_account_id' },
  expiresAt: { type: DataTypes.DATE, allowNull: false, field: 'expires_at' },
}, { sequelize, tableName: 'applicant_auth_sessions', underscored: true });

export class ApplicantAuthOtp extends Model {
  declare id: number;
  declare admissionAccountId: number;
  declare channel: 'EMAIL' | 'PHONE';
  declare purpose: 'VERIFY' | 'RESET_PASSWORD';
  declare codeHash: string;
  declare expiresAt: Date;
  declare attempts: number;
  declare consumedAt: Date | null;
  declare lastSentAt: Date;
}

ApplicantAuthOtp.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  admissionAccountId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'admission_account_id' },
  channel: { type: DataTypes.ENUM('EMAIL', 'PHONE'), allowNull: false },
  purpose: { type: DataTypes.ENUM('VERIFY', 'RESET_PASSWORD'), allowNull: false },
  codeHash: { type: DataTypes.STRING(64), allowNull: false, field: 'code_hash' },
  expiresAt: { type: DataTypes.DATE, allowNull: false, field: 'expires_at' },
  attempts: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
  consumedAt: { type: DataTypes.DATE, allowNull: true, field: 'consumed_at' },
  lastSentAt: { type: DataTypes.DATE, allowNull: false, field: 'last_sent_at' },
}, { sequelize, tableName: 'applicant_auth_otps', underscored: true });

export class ApplicantMessageOutbox extends Model {
  declare id: number;
  declare eventKey: string;
  declare channel: 'SMS';
  declare recipient: string;
  declare body: string;
  declare status: 'PENDING' | 'SENT' | 'FAILED';
  declare attempts: number;
  declare lastError: string | null;
  declare nextAttemptAt: Date;
  declare sentAt: Date | null;
}

ApplicantMessageOutbox.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  eventKey: { type: DataTypes.STRING(160), allowNull: false, unique: true, field: 'event_key' },
  channel: { type: DataTypes.ENUM('SMS'), allowNull: false },
  recipient: { type: DataTypes.STRING(190), allowNull: false },
  body: { type: DataTypes.TEXT, allowNull: false },
  status: { type: DataTypes.ENUM('PENDING', 'SENT', 'FAILED'), allowNull: false, defaultValue: 'PENDING' },
  attempts: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
  lastError: { type: DataTypes.STRING(1000), allowNull: true, field: 'last_error' },
  nextAttemptAt: { type: DataTypes.DATE, allowNull: false, field: 'next_attempt_at' },
  sentAt: { type: DataTypes.DATE, allowNull: true, field: 'sent_at' },
}, { sequelize, tableName: 'applicant_message_outbox', underscored: true });
