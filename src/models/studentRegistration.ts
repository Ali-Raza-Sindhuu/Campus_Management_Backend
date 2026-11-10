import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../db/connection.js';
import { Course, Semester, User } from './index.js';
import { CourseOffering, CourseOfferingSection } from './academicStructure.js';
import { StudentAdmissionRecord } from './admissionManagement.js';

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
  declare isPassing: boolean;
  declare attemptNumber: number;
  declare overrideApproved: boolean;
  declare overrideReason: string | null;
  declare overrideBy: number | null;
  declare registeredAt: Date;
  declare droppedAt: Date | null;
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
  isPassing: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_passing' },
  attemptNumber: uint('attempt_number', false, { defaultValue: 1 }),
  overrideApproved: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'override_approved' },
  overrideReason: { type: DataTypes.TEXT, allowNull: true, field: 'override_reason' },
  overrideBy: uint('override_by'),
  registeredAt: { type: DataTypes.DATE, allowNull: false, field: 'registered_at', defaultValue: DataTypes.NOW },
  droppedAt: { type: DataTypes.DATE, allowNull: true, field: 'dropped_at' },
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
