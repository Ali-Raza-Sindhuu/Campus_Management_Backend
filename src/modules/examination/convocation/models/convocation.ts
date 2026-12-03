import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';

export class ConvocationEvent extends Model {
  declare id: number;
  declare title: string;
  declare academicYearId: number;
  declare date: string;
  declare venue: string;
  declare registrationDeadline: string | null;
  declare status: 'DRAFT' | 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED';
  declare version: number;
  declare createdBy: number | null;
  declare updatedBy: number | null;
}

ConvocationEvent.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    title: { type: DataTypes.STRING(180), allowNull: false },
    academicYearId: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      field: 'academic_year_id',
    },
    date: { type: DataTypes.DATEONLY, allowNull: false },
    venue: { type: DataTypes.STRING(255), allowNull: false },
    registrationDeadline: {
      type: DataTypes.DATEONLY,
      allowNull: true,
      field: 'registration_deadline',
    },
    status: {
      type: DataTypes.ENUM('DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED'),
      allowNull: false,
      defaultValue: 'DRAFT',
    },
    version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
    updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
  },
  { sequelize, tableName: 'convocation_events', underscored: true }
);

export class ConvocationRegistration extends Model {
  declare id: number;
  declare eventId: number;
  declare studentId: number;
  declare graduationApplicationId: number;
  declare status: 'INVITED' | 'CONFIRMED' | 'DECLINED' | 'ATTENDED' | 'ABSENT';
  declare guestCount: number;
  declare attendanceMarkedAt: Date | null;
  declare attendanceMarkedBy: number | null;
  declare award: string | null;
}

ConvocationRegistration.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    eventId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'event_id' },
    studentId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_id' },
    graduationApplicationId: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      field: 'graduation_application_id',
    },
    status: {
      type: DataTypes.ENUM('INVITED', 'CONFIRMED', 'DECLINED', 'ATTENDED', 'ABSENT'),
      allowNull: false,
      defaultValue: 'INVITED',
    },
    guestCount: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: false,
      defaultValue: 0,
      field: 'guest_count',
    },
    attendanceMarkedAt: { type: DataTypes.DATE, allowNull: true, field: 'attendance_marked_at' },
    attendanceMarkedBy: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      field: 'attendance_marked_by',
    },
    award: { type: DataTypes.STRING(255), allowNull: true },
  },
  {
    sequelize,
    tableName: 'convocation_registrations',
    underscored: true,
    indexes: [
      { unique: true, fields: ['event_id', 'student_id'], name: 'uq_convocation_event_student' },
    ],
  }
);
