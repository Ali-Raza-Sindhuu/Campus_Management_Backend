import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { Course, Semester, User } from '../../../../models/index.js';
import { CourseOffering, CourseOfferingSection } from '../../structure/models/academicStructure.js';
import { StudentAdmissionRecord } from '../../../admissions/index.js';

const decimal = (name: string) => function getter(this: Model): number | null { const value = this.getDataValue(name) as unknown; return value == null ? null : Number(value); };
const uint = (field: string, allowNull = true, extra: Record<string, unknown> = {}) => ({ type: DataTypes.INTEGER.UNSIGNED, allowNull, field, ...extra });

export class StudentCourseRegistration extends Model {
  declare id: number;
  declare studentUserId: number;
  declare studentAdmissionRecordId: number | null;
  declare semesterId: number;
  declare courseOfferingId: number;
  declare sectionId: number;
  declare courseId: number;
  declare status: 'REGISTERED' | 'WAITLISTED' | 'DROPPED' | 'WITHDRAWN' | 'COMPLETED' | 'FAILED';
  declare registrationType: 'REGULAR' | 'REPEAT' | 'REMEDIAL' | 'AUDIT';
  declare credits: number;
  declare waitlistPosition: number | null;
  declare grade: string | null;
  declare gradePoints: number | null;
  declare gradingSystemVersionId: number | null;
  declare isPassing: boolean;
  declare attemptNumber: number;
  declare overrideApproved: boolean;
  declare overrideReason: string | null;
  declare overrideBy: number | null;
  declare registeredAt: Date;
  declare droppedAt: Date | null;
  declare withdrawnAt: Date | null;
  declare advisorApprovalStatus: 'NOT_REQUIRED' | 'PENDING' | 'APPROVED' | 'REJECTED';
  declare advisorApprovedBy: number | null;
  declare advisorApprovedAt: Date | null;
  declare advisorNotes: string | null;
  declare version: number;
  declare createdBy: number | null;
  declare updatedBy: number | null;
}

StudentCourseRegistration.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  studentAdmissionRecordId: uint('student_admission_record_id'),
  semesterId: uint('semester_id', false),
  courseOfferingId: uint('course_offering_id', false),
  sectionId: uint('section_id', false),
  courseId: uint('course_id', false),
  status: { type: DataTypes.ENUM('REGISTERED', 'WAITLISTED', 'DROPPED', 'WITHDRAWN', 'COMPLETED', 'FAILED'), allowNull: false, defaultValue: 'REGISTERED' },
  registrationType: { type: DataTypes.ENUM('REGULAR', 'REPEAT', 'REMEDIAL', 'AUDIT'), allowNull: false, defaultValue: 'REGULAR', field: 'registration_type' },
  credits: uint('credits', false, { defaultValue: 3 }),
  waitlistPosition: uint('waitlist_position'),
  grade: { type: DataTypes.STRING(10), allowNull: true },
  gradePoints: { type: DataTypes.DECIMAL(4, 2), allowNull: true, field: 'grade_points', get: decimal('gradePoints') },
  gradingSystemVersionId: uint('grading_system_version_id'),
  isPassing: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_passing' },
  attemptNumber: uint('attempt_number', false, { defaultValue: 1 }),
  overrideApproved: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'override_approved' },
  overrideReason: { type: DataTypes.TEXT, allowNull: true, field: 'override_reason' },
  overrideBy: uint('override_by'),
  registeredAt: { type: DataTypes.DATE, allowNull: false, field: 'registered_at', defaultValue: DataTypes.NOW },
  droppedAt: { type: DataTypes.DATE, allowNull: true, field: 'dropped_at' },
  withdrawnAt: { type: DataTypes.DATE, allowNull: true, field: 'withdrawn_at' },
  advisorApprovalStatus: { type: DataTypes.ENUM('NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED'), allowNull: false, defaultValue: 'NOT_REQUIRED', field: 'advisor_approval_status' },
  advisorApprovedBy: uint('advisor_approved_by'),
  advisorApprovedAt: { type: DataTypes.DATE, allowNull: true, field: 'advisor_approved_at' },
  advisorNotes: { type: DataTypes.TEXT, allowNull: true, field: 'advisor_notes' },
  version: uint('version', false, { defaultValue: 0 }),
  createdBy: uint('created_by'),
  updatedBy: uint('updated_by'),
}, {
  sequelize,
  tableName: 'student_course_registrations',
  underscored: true,
  indexes: [
    { unique: true, fields: ['student_user_id', 'semester_id', 'course_id', 'attempt_number'], name: 'uq_student_course_semester_attempt' },
    { fields: ['section_id', 'status'], name: 'idx_reg_section_status' },
    { fields: ['student_user_id', 'semester_id'], name: 'idx_reg_student_semester' },
    { fields: ['student_user_id', 'course_id'], name: 'idx_reg_student_course' },
    { fields: ['course_offering_id', 'status'], name: 'idx_reg_offering_status' },
  ],
});

export class StudentSemesterProgression extends Model {
  declare id: number;
  declare studentUserId: number;
  declare studentAdmissionRecordId: number | null;
  declare semesterId: number;
  declare semesterNumber: number;
  declare creditsAttempted: number;
  declare creditsEarned: number;
  declare gpa: number | null;
  declare cgpa: number | null;
  declare status: 'ELIGIBLE' | 'PROBATION' | 'SUSPENDED' | 'PROGRESSED' | 'COMPLETED';
  declare remarks: string | null;
  declare evaluatedAt: Date | null;
  declare evaluatedBy: number | null;
}

StudentSemesterProgression.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  studentAdmissionRecordId: uint('student_admission_record_id'),
  semesterId: uint('semester_id', false),
  semesterNumber: uint('semester_number', false, { defaultValue: 1 }),
  creditsAttempted: uint('credits_attempted', false, { defaultValue: 0 }),
  creditsEarned: uint('credits_earned', false, { defaultValue: 0 }),
  gpa: { type: DataTypes.DECIMAL(4, 2), allowNull: true, get: decimal('gpa') },
  cgpa: { type: DataTypes.DECIMAL(4, 2), allowNull: true, get: decimal('cgpa') },
  status: { type: DataTypes.ENUM('ELIGIBLE', 'PROBATION', 'SUSPENDED', 'PROGRESSED', 'COMPLETED'), allowNull: false, defaultValue: 'ELIGIBLE' },
  remarks: { type: DataTypes.TEXT, allowNull: true },
  evaluatedAt: { type: DataTypes.DATE, allowNull: true, field: 'evaluated_at' },
  evaluatedBy: uint('evaluated_by'),
}, {
  sequelize,
  tableName: 'student_semester_progressions',
  underscored: true,
  indexes: [
    { unique: true, fields: ['student_user_id', 'semester_id'], name: 'uq_student_semester_progression' },
    { fields: ['student_user_id', 'status'], name: 'idx_progression_student_status' },
  ],
});

// Associations
User.hasMany(StudentCourseRegistration, { foreignKey: 'studentUserId', as: 'courseRegistrations' });
StudentCourseRegistration.belongsTo(User, { foreignKey: 'studentUserId', as: 'student' });

CourseOffering.hasMany(StudentCourseRegistration, { foreignKey: 'courseOfferingId', as: 'registrations' });
StudentCourseRegistration.belongsTo(CourseOffering, { foreignKey: 'courseOfferingId', as: 'offering' });

CourseOfferingSection.hasMany(StudentCourseRegistration, { foreignKey: 'sectionId', as: 'registrations' });
StudentCourseRegistration.belongsTo(CourseOfferingSection, { foreignKey: 'sectionId', as: 'section' });

Course.hasMany(StudentCourseRegistration, { foreignKey: 'courseId', as: 'studentRegistrations' });
StudentCourseRegistration.belongsTo(Course, { foreignKey: 'courseId', as: 'course' });

Semester.hasMany(StudentCourseRegistration, { foreignKey: 'semesterId', as: 'registrations' });
StudentCourseRegistration.belongsTo(Semester, { foreignKey: 'semesterId', as: 'semester' });

StudentAdmissionRecord.hasMany(StudentCourseRegistration, { foreignKey: 'studentAdmissionRecordId', as: 'registrations' });
StudentCourseRegistration.belongsTo(StudentAdmissionRecord, { foreignKey: 'studentAdmissionRecordId', as: 'admissionRecord' });

User.hasMany(StudentSemesterProgression, { foreignKey: 'studentUserId', as: 'progressions' });
StudentSemesterProgression.belongsTo(User, { foreignKey: 'studentUserId', as: 'student' });

Semester.hasMany(StudentSemesterProgression, { foreignKey: 'semesterId', as: 'progressions' });
StudentSemesterProgression.belongsTo(Semester, { foreignKey: 'semesterId', as: 'semester' });

StudentAdmissionRecord.hasMany(StudentSemesterProgression, { foreignKey: 'studentAdmissionRecordId', as: 'progressions' });
StudentSemesterProgression.belongsTo(StudentAdmissionRecord, { foreignKey: 'studentAdmissionRecordId', as: 'admissionRecord' });

export class RegistrationSettings extends Model {
  declare id: number;
  declare advisorApprovalRequired: boolean;
  declare waitlistEnabled: boolean;
  declare maxRepeatAttempts: number;
  declare dropRefundAfterDeadline: boolean;
  declare perCreditFeeAmount: number;
  declare version: number;
  declare updatedBy: number | null;
}
RegistrationSettings.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    advisorApprovalRequired: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'advisor_approval_required' },
    waitlistEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'waitlist_enabled' },
    maxRepeatAttempts: uint('max_repeat_attempts', false, { defaultValue: 3 }),
    dropRefundAfterDeadline: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'drop_refund_after_deadline' },
    perCreditFeeAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0, field: 'per_credit_fee_amount', get: decimal('perCreditFeeAmount') },
    version: uint('version', false, { defaultValue: 0 }),
    updatedBy: uint('updated_by'),
  },
  { sequelize, tableName: 'registration_settings', underscored: true },
);

export class RegistrationWaitlist extends Model {
  declare id: number;
  declare studentUserId: number;
  declare semesterId: number;
  declare courseOfferingId: number;
  declare sectionId: number;
  declare position: number;
  declare status: 'WAITING' | 'PROMOTED' | 'EXPIRED' | 'CANCELLED';
  declare promotedRegistrationId: number | null;
  declare promotedAt: Date | null;
}
RegistrationWaitlist.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    studentUserId: uint('student_user_id', false),
    semesterId: uint('semester_id', false),
    courseOfferingId: uint('course_offering_id', false),
    sectionId: uint('section_id', false),
    position: uint('position', false),
    status: { type: DataTypes.ENUM('WAITING', 'PROMOTED', 'EXPIRED', 'CANCELLED'), allowNull: false, defaultValue: 'WAITING' },
    promotedRegistrationId: uint('promoted_registration_id'),
    promotedAt: { type: DataTypes.DATE, allowNull: true, field: 'promoted_at' },
  },
  { sequelize, tableName: 'registration_waitlist', underscored: true },
);

export class StudentRegistrationHistory extends Model {
  declare id: number;
  declare registrationId: number;
  declare fromStatus: string | null;
  declare toStatus: string;
  declare reason: string | null;
  declare actorId: number | null;
  declare createdAt: Date;
}
StudentRegistrationHistory.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    registrationId: uint('registration_id', false),
    fromStatus: { type: DataTypes.STRING(30), allowNull: true, field: 'from_status' },
    toStatus: { type: DataTypes.STRING(30), allowNull: false, field: 'to_status' },
    reason: { type: DataTypes.TEXT, allowNull: true },
    actorId: uint('actor_id'),
    createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at', defaultValue: DataTypes.NOW },
  },
  { sequelize, tableName: 'student_registration_history', underscored: true, timestamps: false },
);

export class StudentAttendanceSession extends Model {
  declare id: number;
  declare semesterId: number;
  declare sectionId: number;
  declare timetableSlotId: number;
  declare sessionDate: string;
  declare startTime: string;
  declare endTime: string;
  declare classType: 'LECTURE' | 'LAB' | 'TUTORIAL';
  declare roomId: number | null;
  declare employeeId: number | null;
  declare status: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';
}
StudentAttendanceSession.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    semesterId: uint('semester_id', false),
    sectionId: uint('section_id', false),
    timetableSlotId: uint('timetable_slot_id', false),
    sessionDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'session_date' },
    startTime: { type: DataTypes.TIME, allowNull: false, field: 'start_time' },
    endTime: { type: DataTypes.TIME, allowNull: false, field: 'end_time' },
    classType: { type: DataTypes.ENUM('LECTURE', 'LAB', 'TUTORIAL'), allowNull: false, defaultValue: 'LECTURE', field: 'class_type' },
    roomId: uint('room_id'),
    employeeId: uint('employee_id'),
    status: { type: DataTypes.ENUM('SCHEDULED', 'COMPLETED', 'CANCELLED'), allowNull: false, defaultValue: 'SCHEDULED' },
  },
  { sequelize, tableName: 'student_attendance_sessions', underscored: true },
);

RegistrationWaitlist.belongsTo(User, { foreignKey: 'studentUserId', as: 'student' });
RegistrationWaitlist.belongsTo(CourseOffering, { foreignKey: 'courseOfferingId', as: 'offering' });
RegistrationWaitlist.belongsTo(CourseOfferingSection, { foreignKey: 'sectionId', as: 'section' });
RegistrationWaitlist.belongsTo(Semester, { foreignKey: 'semesterId', as: 'semester' });
StudentRegistrationHistory.belongsTo(StudentCourseRegistration, { foreignKey: 'registrationId', as: 'registration' });
StudentAttendanceSession.belongsTo(CourseOfferingSection, { foreignKey: 'sectionId', as: 'section' });
StudentAttendanceSession.belongsTo(Semester, { foreignKey: 'semesterId', as: 'semester' });
