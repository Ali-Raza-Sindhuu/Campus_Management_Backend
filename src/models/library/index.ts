import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../db/connection.js';

export type LibraryMemberType = 'STUDENT' | 'STAFF';
export type LibraryCopyStatus = 'AVAILABLE' | 'ISSUED' | 'RESERVED' | 'LOST' | 'DAMAGED' | 'WITHDRAWN';
export type LibraryMemberStatus = 'ACTIVE' | 'SUSPENDED' | 'WITHDRAWN';
export type LibraryLoanStatus = 'ACTIVE' | 'RETURNED' | 'LOST';
export type LibraryReservationStatus = 'QUEUED' | 'HOLD' | 'FULFILLED' | 'CANCELLED' | 'EXPIRED';
export type LibraryFineStatus = 'UNPAID' | 'POSTED' | 'PAID' | 'WAIVED';

export interface LibraryMemberRow extends Record<string, unknown> {
  id: number;
  member_type: LibraryMemberType;
  student_id: number | null;
  hr_employee_id: number | null;
  status: LibraryMemberStatus;
}

export interface LibrarySettingsRow extends Record<string, unknown> {
  member_type: LibraryMemberType;
  loan_days: number;
  max_loans: number;
  max_renewals: number;
  fine_per_day: number;
  fine_cap: number;
  unpaid_fine_threshold: number;
  overdue_block_days: number;
  version: number;
}

export interface LibraryLoanRow extends Record<string, unknown> {
  id: number;
  copy_id: number;
  member_id: number;
  issued_at: Date;
  due_at: Date;
  returned_at: Date | null;
  renew_count: number;
  status: LibraryLoanStatus;
  fine_amount: number;
  active_key: number | null;
  version: number;
}

export interface LibraryReservationRow extends Record<string, unknown> {
  id: number;
  title_id: number;
  member_id: number;
  status: LibraryReservationStatus;
  queue_position: number;
  notified_at: Date | null;
  expires_at: Date | null;
}

export interface LibraryFineRow extends Record<string, unknown> {
  id: number;
  loan_id: number;
  member_id: number;
  amount: number;
  reason: string;
  status: LibraryFineStatus;
  ledger_entry_id: number | null;
  accrual_date: string | null;
}

const id = { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true };
const uint = (field: string, allowNull = true, defaultValue?: number) => ({
  type: DataTypes.INTEGER.UNSIGNED,
  allowNull,
  field,
  ...(defaultValue === undefined ? {} : { defaultValue }),
});
const amount = (field: string, allowNull = false, defaultValue?: number) => ({
  type: DataTypes.DECIMAL(14, 2),
  allowNull,
  field,
  ...(defaultValue === undefined ? {} : { defaultValue }),
});
const timestampModel = (tableName: string) => ({ sequelize, tableName, underscored: true });

export class LibrarySettings extends Model {
  declare id: number;
  declare memberType: LibraryMemberType;
  declare loanDays: number;
  declare maxLoans: number;
  declare maxRenewals: number;
  declare finePerDay: number;
  declare fineCap: number;
  declare unpaidFineThreshold: number;
  declare overdueBlockDays: number;
  declare version: number;
}

LibrarySettings.init({
  id,
  memberType: { type: DataTypes.ENUM('STUDENT', 'STAFF'), allowNull: false, unique: true, field: 'member_type' },
  loanDays: uint('loan_days', false),
  maxLoans: uint('max_loans', false),
  maxRenewals: uint('max_renewals', false),
  finePerDay: amount('fine_per_day'),
  fineCap: amount('fine_cap'),
  unpaidFineThreshold: amount('unpaid_fine_threshold'),
  overdueBlockDays: uint('overdue_block_days', false),
  version: uint('version', false, 0),
}, timestampModel('library_settings'));

export class LibraryCategory extends Model {
  declare id: number;
  declare name: string;
  declare description: string | null;
  declare version: number;
}

LibraryCategory.init({
  id,
  name: { type: DataTypes.STRING(120), allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: true },
  version: uint('version', false, 0),
}, timestampModel('library_categories'));

export class LibraryTitle extends Model {
  declare id: number;
  declare isbn: string | null;
  declare title: string;
  declare authors: string[];
  declare publisher: string | null;
  declare year: number | null;
  declare edition: string | null;
  declare language: string | null;
  declare categoryId: number | null;
  declare subjects: string[];
  declare description: string | null;
  declare status: 'ACTIVE' | 'INACTIVE';
  declare version: number;
}

LibraryTitle.init({
  id,
  isbn: { type: DataTypes.STRING(20), allowNull: true },
  title: { type: DataTypes.STRING(240), allowNull: false },
  authors: { type: DataTypes.JSON, allowNull: false },
  publisher: { type: DataTypes.STRING(180), allowNull: true },
  year: uint('year'),
  edition: { type: DataTypes.STRING(80), allowNull: true },
  language: { type: DataTypes.STRING(80), allowNull: true },
  categoryId: uint('category_id'),
  subjects: { type: DataTypes.JSON, allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: true },
  status: { type: DataTypes.ENUM('ACTIVE', 'INACTIVE'), allowNull: false, defaultValue: 'ACTIVE' },
  version: uint('version', false, 0),
}, timestampModel('library_titles'));

export class LibraryCopy extends Model {
  declare id: number;
  declare barcode: string;
  declare titleId: number;
  declare shelfLocation: string | null;
  declare status: LibraryCopyStatus;
  declare heldForReservationId: number | null;
  declare version: number;
}

LibraryCopy.init({
  id,
  barcode: { type: DataTypes.STRING(80), allowNull: false, unique: true },
  titleId: uint('title_id', false),
  shelfLocation: { type: DataTypes.STRING(120), allowNull: true, field: 'shelf_location' },
  status: { type: DataTypes.ENUM('AVAILABLE', 'ISSUED', 'RESERVED', 'LOST', 'DAMAGED', 'WITHDRAWN'), allowNull: false, defaultValue: 'AVAILABLE' },
  heldForReservationId: uint('held_for_reservation_id'),
  version: uint('version', false, 0),
}, timestampModel('library_copies'));

export class LibraryMember extends Model {
  declare id: number;
  declare memberType: LibraryMemberType;
  declare studentId: number | null;
  declare hrEmployeeId: number | null;
  declare status: LibraryMemberStatus;
}

LibraryMember.init({
  id,
  memberType: { type: DataTypes.ENUM('STUDENT', 'STAFF'), allowNull: false, field: 'member_type' },
  studentId: uint('student_id'),
  hrEmployeeId: uint('hr_employee_id'),
  status: { type: DataTypes.ENUM('ACTIVE', 'SUSPENDED', 'WITHDRAWN'), allowNull: false, defaultValue: 'ACTIVE' },
}, timestampModel('library_members'));

export class LibraryLoan extends Model {
  declare id: number;
  declare copyId: number;
  declare memberId: number;
  declare issuedAt: Date;
  declare dueAt: Date;
  declare returnedAt: Date | null;
  declare renewCount: number;
  declare status: LibraryLoanStatus;
  declare fineAmount: number;
  declare activeKey: number | null;
  declare version: number;
}

LibraryLoan.init({
  id,
  copyId: uint('copy_id', false),
  memberId: uint('member_id', false),
  issuedAt: { type: DataTypes.DATE, allowNull: false, field: 'issued_at' },
  dueAt: { type: DataTypes.DATE, allowNull: false, field: 'due_at' },
  returnedAt: { type: DataTypes.DATE, allowNull: true, field: 'returned_at' },
  renewCount: uint('renew_count', false, 0),
  status: { type: DataTypes.ENUM('ACTIVE', 'RETURNED', 'LOST'), allowNull: false, defaultValue: 'ACTIVE' },
  fineAmount: amount('fine_amount', false, 0),
  activeKey: uint('active_key'),
  version: uint('version', false, 0),
}, timestampModel('library_loans'));

export class LibraryReservation extends Model {
  declare id: number;
  declare titleId: number;
  declare memberId: number;
  declare status: LibraryReservationStatus;
  declare queuePosition: number;
  declare notifiedAt: Date | null;
  declare expiresAt: Date | null;
}

LibraryReservation.init({
  id,
  titleId: uint('title_id', false),
  memberId: uint('member_id', false),
  status: { type: DataTypes.ENUM('QUEUED', 'HOLD', 'FULFILLED', 'CANCELLED', 'EXPIRED'), allowNull: false, defaultValue: 'QUEUED' },
  queuePosition: uint('queue_position', false),
  notifiedAt: { type: DataTypes.DATE, allowNull: true, field: 'notified_at' },
  expiresAt: { type: DataTypes.DATE, allowNull: true, field: 'expires_at' },
}, timestampModel('library_reservations'));

export class LibraryFine extends Model {
  declare id: number;
  declare loanId: number;
  declare memberId: number;
  declare amount: number;
  declare reason: string;
  declare status: LibraryFineStatus;
  declare ledgerEntryId: number | null;
  declare accrualDate: string | null;
}

LibraryFine.init({
  id,
  loanId: uint('loan_id', false),
  memberId: uint('member_id', false),
  amount: amount('amount'),
  reason: { type: DataTypes.STRING(120), allowNull: false },
  status: { type: DataTypes.ENUM('UNPAID', 'POSTED', 'PAID', 'WAIVED'), allowNull: false, defaultValue: 'UNPAID' },
  ledgerEntryId: uint('ledger_entry_id'),
  accrualDate: { type: DataTypes.DATEONLY, allowNull: true, field: 'accrual_date' },
}, timestampModel('library_fines'));

export class CourseReadingListItem extends Model {
  declare id: number;
  declare courseId: number;
  declare titleId: number;
  declare requirementType: 'REQUIRED' | 'RECOMMENDED';
}

CourseReadingListItem.init({
  id,
  courseId: uint('course_id', false),
  titleId: uint('title_id', false),
  requirementType: { type: DataTypes.ENUM('REQUIRED', 'RECOMMENDED'), allowNull: false, field: 'requirement_type' },
}, timestampModel('course_reading_list'));
