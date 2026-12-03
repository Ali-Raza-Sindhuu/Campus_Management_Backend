import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';

export class InstitutionProfile extends Model {
  declare id: number;
  declare name: string;
  declare shortName: string | null;
  declare code: string;
  declare institutionType: 'UNIVERSITY' | 'COLLEGE' | 'INSTITUTE';
  declare email: string;
  declare phone: string | null;
  declare website: string | null;
  declare address: string | null;
  declare city: string | null;
  declare country: string | null;
  declare status: 'ACTIVE' | 'INACTIVE';
  declare updatedBy: number | null;
}

InstitutionProfile.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true },
  name: { type: DataTypes.STRING(180), allowNull: false },
  shortName: { type: DataTypes.STRING(50), allowNull: true, field: 'short_name' },
  code: { type: DataTypes.STRING(40), allowNull: false, unique: true },
  institutionType: { type: DataTypes.ENUM('UNIVERSITY', 'COLLEGE', 'INSTITUTE'), allowNull: false, field: 'institution_type' },
  email: { type: DataTypes.STRING(190), allowNull: false },
  phone: { type: DataTypes.STRING(40), allowNull: true },
  website: { type: DataTypes.STRING(255), allowNull: true },
  address: { type: DataTypes.TEXT, allowNull: true },
  city: { type: DataTypes.STRING(100), allowNull: true },
  country: { type: DataTypes.STRING(100), allowNull: true },
  status: { type: DataTypes.ENUM('ACTIVE', 'INACTIVE'), allowNull: false, defaultValue: 'ACTIVE' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, { sequelize, tableName: 'institution_profiles', underscored: true });

export class AcademicRoom extends Model {
  declare id: number;
  declare code: string;
  declare name: string | null;
  declare block: string;
  declare floor: string | null;
  declare type: string;
  declare capacity: number;
  declare equipment: string | null;
  declare area: number | null;
  declare description: string | null;
  declare status: 'AVAILABLE' | 'UNDER_MAINTENANCE' | 'INACTIVE';
  declare createdBy: number | null;
  declare updatedBy: number | null;
}

AcademicRoom.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  code: { type: DataTypes.STRING(40), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(120), allowNull: true },
  block: { type: DataTypes.STRING(120), allowNull: false },
  floor: { type: DataTypes.STRING(30), allowNull: true },
  type: { type: DataTypes.STRING(80), allowNull: false },
  capacity: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  equipment: { type: DataTypes.TEXT, allowNull: true },
  area: { type: DataTypes.DECIMAL(8, 2), allowNull: true },
  description: { type: DataTypes.TEXT, allowNull: true },
  status: { type: DataTypes.ENUM('AVAILABLE', 'UNDER_MAINTENANCE', 'INACTIVE'), allowNull: false, defaultValue: 'AVAILABLE' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, { sequelize, tableName: 'academic_rooms', underscored: true, indexes: [{ fields: ['status', 'block'] }] });

export class AcademicTimetableSlot extends Model {
  declare id: number;
  declare semesterId: number;
  declare sectionInstructorId: number;
  declare cohortSectionId: number | null;
  declare roomId: number;
  declare dayOfWeek: 'MONDAY' | 'TUESDAY' | 'WEDNESDAY' | 'THURSDAY' | 'FRIDAY' | 'SATURDAY';
  declare startTime: string;
  declare endTime: string;
  declare classType: 'LECTURE' | 'LAB' | 'TUTORIAL';
  declare status: 'PLANNED' | 'PUBLISHED' | 'CANCELLED';
  declare version: number;
  declare createdBy: number | null;
  declare updatedBy: number | null;
}

AcademicTimetableSlot.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  semesterId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'semester_id' },
  sectionInstructorId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'section_instructor_id' },
  cohortSectionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'cohort_section_id' },
  roomId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'room_id' },
  dayOfWeek: { type: DataTypes.ENUM('MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'), allowNull: false, field: 'day_of_week' },
  startTime: { type: DataTypes.TIME, allowNull: false, field: 'start_time' },
  endTime: { type: DataTypes.TIME, allowNull: false, field: 'end_time' },
  classType: { type: DataTypes.ENUM('LECTURE', 'LAB', 'TUTORIAL'), allowNull: false, field: 'class_type' },
  status: { type: DataTypes.ENUM('PLANNED', 'PUBLISHED', 'CANCELLED'), allowNull: false, defaultValue: 'PLANNED' },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, {
  sequelize,
  tableName: 'academic_timetable_slots',
  underscored: true,
  indexes: [
    { fields: ['semester_id', 'day_of_week', 'status'] },
    { fields: ['room_id', 'semester_id', 'day_of_week'] },
    { fields: ['section_instructor_id', 'semester_id', 'day_of_week'] },
    { fields: ['cohort_section_id', 'semester_id', 'day_of_week'] },
  ],
});
