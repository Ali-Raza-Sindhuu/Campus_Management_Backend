import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { parseJsonAttribute } from '../../../../db/jsonAttribute.js';
import { AcademicYear, AdmissionSession, Course, CurriculumElectiveGroup, CurriculumVersion, Department, Degree, DegreeType, Program, ProgramAdmissionSession, Semester } from '../../../../models/index.js';

/**
 * Academic structure models added on top of the existing catalogue/curriculum models:
 * structure rules (HEC), term offerings and sections, programme cohorts, pathways and
 * programme graduation requirements. They live in their own module so that models/index.ts
 * does not need to import itself circularly. Import from here when you need them.
 */
const decimal = (name: string) => function getter(this: Model): number | null { const value = this.getDataValue(name) as unknown; return value == null ? null : Number(value); };
const uint = (field: string, allowNull = true, extra: Record<string, unknown> = {}) => ({ type: DataTypes.INTEGER.UNSIGNED, allowNull, field, ...extra });

export class ProgrammeStructureRule extends Model {
  declare id: number; declare degreeTypeId: number; declare degreeLevelId: number | null; declare code: string; declare name: string; declare description: string | null;
  declare effectiveFrom: string; declare effectiveUntil: string | null; declare status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'; declare enforcementMode: 'ADVISORY' | 'STRICT';
  declare entryQualification: string | null; declare assessmentSystem: 'SEMESTER' | 'ANNUAL' | 'MODULAR'; declare isCreditBearing: boolean;
  declare minimumRegularSemesters: number | null; declare maximumRegularSemesters: number | null; declare maximumCompletionSemesters: number | null;
  declare minimumCreditHours: number | null; declare maximumCreditHours: number | null;
  declare generalEducationMinimumCredits: number | null; declare generalEducationCompletionSemester: number | null;
  declare majorMinimumCredits: number | null; declare majorMaximumCredits: number | null; declare interdisciplinaryMinimumCredits: number | null;
  declare courseworkMinimumCredits: number | null; declare thesisMinimumCredits: number | null; declare capstoneCredits: number | null; declare internshipCredits: number | null;
  declare regularLoadMinimum: number | null; declare regularLoadMaximum: number | null; declare regularLoadExceptionMaximum: number | null;
  declare summerLoadMaximum: number | null; declare summerRegularCoursesAllowed: boolean; declare minimumGraduationCgpa: number | null; declare sourceNote: string | null;
  declare createdBy: number | null; declare updatedBy: number | null;
}
ProgrammeStructureRule.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  degreeTypeId: uint('degree_type_id', false), degreeLevelId: uint('degree_level_id'), code: { type: DataTypes.STRING(60), allowNull: false, unique: true }, name: { type: DataTypes.STRING(180), allowNull: false }, description: { type: DataTypes.TEXT, allowNull: true },
  effectiveFrom: { type: DataTypes.DATEONLY, allowNull: false, field: 'effective_from' }, effectiveUntil: { type: DataTypes.DATEONLY, allowNull: true, field: 'effective_until' },
  status: { type: DataTypes.ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED'), allowNull: false, defaultValue: 'DRAFT' },
  enforcementMode: { type: DataTypes.ENUM('ADVISORY', 'STRICT'), allowNull: false, defaultValue: 'ADVISORY', field: 'enforcement_mode' },
  entryQualification: { type: DataTypes.STRING(120), allowNull: true, field: 'entry_qualification' },
  assessmentSystem: { type: DataTypes.ENUM('SEMESTER', 'ANNUAL', 'MODULAR'), allowNull: false, defaultValue: 'SEMESTER', field: 'assessment_system' },
  isCreditBearing: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_credit_bearing' },
  minimumRegularSemesters: uint('minimum_regular_semesters'), maximumRegularSemesters: uint('maximum_regular_semesters'), maximumCompletionSemesters: uint('maximum_completion_semesters'),
  minimumCreditHours: uint('minimum_credit_hours'), maximumCreditHours: uint('maximum_credit_hours'),
  generalEducationMinimumCredits: uint('general_education_minimum_credits'), generalEducationCompletionSemester: uint('general_education_completion_semester'),
  majorMinimumCredits: uint('major_minimum_credits'), majorMaximumCredits: uint('major_maximum_credits'), interdisciplinaryMinimumCredits: uint('interdisciplinary_minimum_credits'),
  courseworkMinimumCredits: uint('coursework_minimum_credits'), thesisMinimumCredits: uint('thesis_minimum_credits'), capstoneCredits: uint('capstone_credits'), internshipCredits: uint('internship_credits'),
  regularLoadMinimum: uint('regular_load_minimum'), regularLoadMaximum: uint('regular_load_maximum'), regularLoadExceptionMaximum: uint('regular_load_exception_maximum'),
  summerLoadMaximum: uint('summer_load_maximum'), summerRegularCoursesAllowed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'summer_regular_courses_allowed' },
  minimumGraduationCgpa: { type: DataTypes.DECIMAL(3, 2), allowNull: true, field: 'minimum_graduation_cgpa', get: decimal('minimumGraduationCgpa') },
  sourceNote: { type: DataTypes.TEXT, allowNull: true, field: 'source_note' }, createdBy: uint('created_by'), updatedBy: uint('updated_by'),
}, { sequelize, tableName: 'programme_structure_rules', indexes: [{ unique: true, fields: ['degree_type_id', 'effective_from'] }, { fields: ['degree_type_id', 'status'] }] });

export class CourseOffering extends Model {
  declare id: number; declare courseId: number; declare programId: number | null; declare curriculumVersionId: number | null; declare admissionSessionId: number | null; declare semesterId: number; declare offeringCode: string | null; declare registrationStart: string | null; declare registrationEnd: string | null; declare offeringPurpose: 'REGULAR' | 'REPEAT' | 'REMEDIAL' | 'DEFICIENCY' | 'ACCELERATED' | 'SPECIAL';
  declare offeringDepartmentId: number | null; declare status: 'PLANNED' | 'OPEN' | 'CLOSED' | 'CANCELLED' | 'COMPLETED'; declare maximumSections: number | null;
  declare summerExceptionReason: string | null; declare notes: string | null; declare createdBy: number | null; declare updatedBy: number | null;
}
CourseOffering.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, courseId: uint('course_id', false), programId: uint('program_id'), curriculumVersionId: uint('curriculum_version_id'), admissionSessionId: uint('admission_session_id'), semesterId: uint('semester_id', false), offeringCode: { type: DataTypes.STRING(80), allowNull: true, unique: true, field: 'offering_code' }, registrationStart: { type: DataTypes.DATEONLY, allowNull: true, field: 'registration_start' }, registrationEnd: { type: DataTypes.DATEONLY, allowNull: true, field: 'registration_end' },
  offeringPurpose: { type: DataTypes.ENUM('REGULAR', 'REPEAT', 'REMEDIAL', 'DEFICIENCY', 'ACCELERATED', 'SPECIAL'), allowNull: false, defaultValue: 'REGULAR', field: 'offering_purpose' },
  offeringDepartmentId: uint('offering_department_id'), status: { type: DataTypes.ENUM('PLANNED', 'OPEN', 'CLOSED', 'CANCELLED', 'COMPLETED'), allowNull: false, defaultValue: 'PLANNED' },
  maximumSections: uint('maximum_sections'), summerExceptionReason: { type: DataTypes.TEXT, allowNull: true, field: 'summer_exception_reason' }, notes: { type: DataTypes.TEXT, allowNull: true },
  createdBy: uint('created_by'), updatedBy: uint('updated_by'),
}, { sequelize, tableName: 'course_offerings', indexes: [{ unique: true, fields: ['course_id', 'semester_id', 'offering_purpose'] }, { fields: ['semester_id', 'status'] }] });

export class CourseOfferingSection extends Model { declare id: number; declare offeringId: number; declare sectionCode: string; declare sectionName: string; declare capacity: number; declare enrolledCount: number; declare status: 'OPEN' | 'CLOSED' | 'CANCELLED'; }
CourseOfferingSection.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, offeringId: uint('offering_id', false), sectionCode: { type: DataTypes.STRING(20), allowNull: false, field: 'section_code' }, sectionName: { type: DataTypes.STRING(120), allowNull: false, field: 'section_name' },
  capacity: uint('capacity', false), enrolledCount: uint('enrolled_count', false, { defaultValue: 0 }), status: { type: DataTypes.ENUM('OPEN', 'CLOSED', 'CANCELLED'), allowNull: false, defaultValue: 'OPEN' },
}, { sequelize, tableName: 'course_offering_sections', indexes: [{ unique: true, fields: ['offering_id', 'section_code'] }] });

export class ProgrammeCohort extends Model {
  declare id: number; declare programId: number; declare curriculumVersionId: number; declare code: string; declare name: string; declare admissionSessionId: number | null;
  declare entrySemesterId: number | null; declare entrySemesterNumber: number; declare expectedCompletionSemesterId: number | null; declare startDate: string | null; declare endDate: string | null;
  declare specializationId: number | null; declare defaultAdvisorEmployeeId: number | null;
  declare intakeCapacity: number | null; declare status: 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED'; declare notes: string | null; declare createdBy: number | null; declare updatedBy: number | null;
}
ProgrammeCohort.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, programId: uint('program_id', false), curriculumVersionId: uint('curriculum_version_id', false),
  code: { type: DataTypes.STRING(50), allowNull: false, unique: true }, name: { type: DataTypes.STRING(180), allowNull: false }, admissionSessionId: uint('admission_session_id'), entrySemesterId: uint('entry_semester_id'),
  entrySemesterNumber: uint('entry_semester_number', false, { defaultValue: 1 }), expectedCompletionSemesterId: uint('expected_completion_semester_id'),
  specializationId: uint('specialization_id'), defaultAdvisorEmployeeId: uint('default_advisor_employee_id'),
  startDate: { type: DataTypes.DATEONLY, allowNull: true, field: 'start_date' }, endDate: { type: DataTypes.DATEONLY, allowNull: true, field: 'end_date' }, intakeCapacity: uint('intake_capacity'),
  status: { type: DataTypes.ENUM('PLANNED', 'ACTIVE', 'COMPLETED', 'CANCELLED'), allowNull: false, defaultValue: 'PLANNED' }, notes: { type: DataTypes.TEXT, allowNull: true }, createdBy: uint('created_by'), updatedBy: uint('updated_by'),
}, { sequelize, tableName: 'programme_cohorts', indexes: [{ fields: ['program_id', 'status'] }, { fields: ['entry_semester_id'] }] });

export class ProgrammeCohortSection extends Model {
  declare id: number; declare cohortId: number; declare sectionCode: string; declare sectionName: string; declare capacity: number; declare status: 'OPEN' | 'CLOSED' | 'CANCELLED'; declare genderRestriction: 'MALE' | 'FEMALE' | 'OTHER' | null; declare programRestrictionId: number | null;
}
ProgrammeCohortSection.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  cohortId: uint('cohort_id', false), sectionCode: { type: DataTypes.STRING(20), allowNull: false, field: 'section_code' }, sectionName: { type: DataTypes.STRING(120), allowNull: false, field: 'section_name' },
  capacity: uint('capacity', false), status: { type: DataTypes.ENUM('OPEN', 'CLOSED', 'CANCELLED'), allowNull: false, defaultValue: 'OPEN' }, genderRestriction: { type: DataTypes.ENUM('MALE', 'FEMALE', 'OTHER'), allowNull: true, field: 'gender_restriction' }, programRestrictionId: uint('program_restriction_id'),
}, { sequelize, tableName: 'programme_cohort_sections', indexes: [{ unique: true, fields: ['cohort_id', 'section_code'] }] });

export class ProgrammePathway extends Model {
  declare id: number; declare fromProgramId: number | null; declare fromQualification: string | null; declare toProgramId: number; declare pathwayType: 'ARTICULATION' | 'EXIT_AWARD' | 'LATERAL_ENTRY';
  declare entrySemesterNumber: number | null; declare exitAfterSemesterNumber: number | null; declare minimumCreditHoursCompleted: number | null; declare minimumCgpa: number | null;
  declare maximumTransferCreditHours: number | null; declare effectiveFrom: string | null; declare effectiveUntil: string | null; declare isActive: boolean; declare notes: string | null; declare createdBy: number | null; declare updatedBy: number | null;
}
ProgrammePathway.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, fromProgramId: uint('from_program_id'), fromQualification: { type: DataTypes.STRING(120), allowNull: true, field: 'from_qualification' }, toProgramId: uint('to_program_id', false),
  pathwayType: { type: DataTypes.ENUM('ARTICULATION', 'EXIT_AWARD', 'LATERAL_ENTRY'), allowNull: false, field: 'pathway_type' }, entrySemesterNumber: uint('entry_semester_number'), exitAfterSemesterNumber: uint('exit_after_semester_number'),
  minimumCreditHoursCompleted: uint('minimum_credit_hours_completed'), minimumCgpa: { type: DataTypes.DECIMAL(3, 2), allowNull: true, field: 'minimum_cgpa', get: decimal('minimumCgpa') }, maximumTransferCreditHours: uint('maximum_transfer_credit_hours'),
  effectiveFrom: { type: DataTypes.DATEONLY, allowNull: true, field: 'effective_from' }, effectiveUntil: { type: DataTypes.DATEONLY, allowNull: true, field: 'effective_until' }, isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
  notes: { type: DataTypes.TEXT, allowNull: true }, createdBy: uint('created_by'), updatedBy: uint('updated_by'),
}, { sequelize, tableName: 'programme_pathways', indexes: [{ fields: ['to_program_id', 'pathway_type', 'is_active'] }, { fields: ['from_program_id', 'pathway_type', 'is_active'] }] });

// The programme_requirements tables were created by migration 024 but never had models.
export type RequirementCategoryName = 'TOTAL_CREDIT_HOURS' | 'MANDATORY_COURSES' | 'ELECTIVE_COURSES' | 'ELECTIVE_CREDIT_HOURS' | 'GENERAL_EDUCATION' | 'CORE_COURSES' | 'MAJOR_REQUIREMENTS' | 'MINIMUM_CGPA' | 'MINIMUM_GPA' | 'COURSE_COMPLETION' | 'PREREQUISITE_COMPLETION' | 'OTHER';
export class ProgrammeRequirement extends Model {
  declare id: number; declare programId: number; declare curriculumVersionId: number | null; declare code: string; declare name: string; declare description: string | null; declare category: RequirementCategoryName;
  declare requirementType: 'ALL' | 'ANY' | 'MINIMUM_COUNT' | 'MINIMUM_CREDITS' | 'MINIMUM_VALUE' | 'BOOLEAN_COMPLETION'; declare requiredValue: number | null; declare unit: string | null; declare isMandatory: boolean; declare displayOrder: number;
  declare configuration: Record<string, unknown>; declare effectiveFrom: string | null; declare effectiveUntil: string | null; declare isActive: boolean; declare status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'; declare createdBy: number | null; declare updatedBy: number | null;
}
ProgrammeRequirement.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, programId: uint('program_id', false), curriculumVersionId: uint('curriculum_version_id'), code: { type: DataTypes.STRING(60), allowNull: false }, name: { type: DataTypes.STRING(180), allowNull: false }, description: { type: DataTypes.TEXT, allowNull: true },
  category: { type: DataTypes.ENUM('TOTAL_CREDIT_HOURS', 'MANDATORY_COURSES', 'ELECTIVE_COURSES', 'ELECTIVE_CREDIT_HOURS', 'GENERAL_EDUCATION', 'CORE_COURSES', 'MAJOR_REQUIREMENTS', 'MINIMUM_CGPA', 'MINIMUM_GPA', 'COURSE_COMPLETION', 'PREREQUISITE_COMPLETION', 'OTHER'), allowNull: false },
  requirementType: { type: DataTypes.ENUM('ALL', 'ANY', 'MINIMUM_COUNT', 'MINIMUM_CREDITS', 'MINIMUM_VALUE', 'BOOLEAN_COMPLETION'), allowNull: false, field: 'requirement_type' },
  requiredValue: { type: DataTypes.DECIMAL(9, 2), allowNull: true, field: 'required_value', get: decimal('requiredValue') }, unit: { type: DataTypes.STRING(40), allowNull: true }, isMandatory: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_mandatory' },
  displayOrder: uint('display_order', false, { defaultValue: 1 }), configuration: { type: DataTypes.JSON, allowNull: false, get() { return parseJsonAttribute(this.getDataValue('configuration')); } },
  effectiveFrom: { type: DataTypes.DATEONLY, allowNull: true, field: 'effective_from' }, effectiveUntil: { type: DataTypes.DATEONLY, allowNull: true, field: 'effective_until' }, isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
  status: { type: DataTypes.ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED'), allowNull: false, defaultValue: 'DRAFT' }, createdBy: uint('created_by'), updatedBy: uint('updated_by'),
}, { sequelize, tableName: 'programme_requirements', indexes: [{ unique: true, fields: ['program_id', 'curriculum_version_id', 'code'] }, { fields: ['program_id', 'category', 'is_active'] }] });

export class ProgrammeRequirementCourse extends Model { declare id: number; declare requirementId: number; declare courseId: number; declare electiveGroupId: number | null; }
ProgrammeRequirementCourse.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, requirementId: uint('requirement_id', false), courseId: uint('course_id', false), electiveGroupId: uint('elective_group_id'),
}, { sequelize, tableName: 'programme_requirement_courses', indexes: [{ unique: true, fields: ['requirement_id', 'course_id'] }] });

export class ProgramLearningOutcome extends Model {
  declare id: number; declare programId: number; declare code: string; declare title: string; declare description: string | null;
  declare status: 'ACTIVE' | 'ARCHIVED'; declare version: number; declare createdAt: Date; declare updatedAt: Date;
}
ProgramLearningOutcome.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  programId: uint('program_id', false, { references: { model: 'programs', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' }),
  code: { type: DataTypes.STRING(40), allowNull: false },
  title: { type: DataTypes.STRING(180), allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: true },
  status: { type: DataTypes.ENUM('ACTIVE', 'ARCHIVED'), allowNull: false, defaultValue: 'ACTIVE' },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
}, {
  sequelize,
  tableName: 'program_learning_outcomes',
  underscored: true,
  indexes: [{ unique: true, fields: ['program_id', 'code'], name: 'uq_program_learning_outcomes_code' }],
});

export class CloPloMapping extends Model {
  declare id: number; declare cloId: number; declare ploId: number; declare level: number; declare createdAt: Date; declare updatedAt: Date;
}
CloPloMapping.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  cloId: uint('clo_id', false, { references: { model: 'course_learning_outcomes', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' }),
  ploId: uint('plo_id', false, { references: { model: 'program_learning_outcomes', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' }),
  level: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, validate: { min: 1, max: 3 } },
}, {
  sequelize,
  tableName: 'clo_plo_mappings',
  underscored: true,
  indexes: [
    { unique: true, fields: ['clo_id', 'plo_id'], name: 'uq_clo_plo_mapping_pair' },
    { fields: ['plo_id'], name: 'idx_clo_plo_mapping_plo' },
  ],
});

DegreeType.hasMany(ProgrammeStructureRule, { foreignKey: 'degreeTypeId', as: 'structureRules' }); ProgrammeStructureRule.belongsTo(DegreeType, { foreignKey: 'degreeTypeId', as: 'degreeType' });
Course.hasMany(CourseOffering, { foreignKey: 'courseId', as: 'offerings' }); CourseOffering.belongsTo(Course, { foreignKey: 'courseId', as: 'course' });
Semester.hasMany(CourseOffering, { foreignKey: 'semesterId', as: 'courseOfferings' }); CourseOffering.belongsTo(Semester, { foreignKey: 'semesterId', as: 'semester' });
Department.hasMany(CourseOffering, { foreignKey: 'offeringDepartmentId', as: 'courseOfferings' }); CourseOffering.belongsTo(Department, { foreignKey: 'offeringDepartmentId', as: 'offeringDepartment' });
Program.hasMany(CourseOffering, { foreignKey: 'programId', as: 'courseOfferings' }); CourseOffering.belongsTo(Program, { foreignKey: 'programId', as: 'program' });
CurriculumVersion.hasMany(CourseOffering, { foreignKey: 'curriculumVersionId', as: 'courseOfferings' }); CourseOffering.belongsTo(CurriculumVersion, { foreignKey: 'curriculumVersionId', as: 'curriculumVersion' });
AdmissionSession.hasMany(CourseOffering, { foreignKey: 'admissionSessionId', as: 'courseOfferings' }); CourseOffering.belongsTo(AdmissionSession, { foreignKey: 'admissionSessionId', as: 'admissionSession' });
CourseOffering.hasMany(CourseOfferingSection, { foreignKey: 'offeringId', as: 'sections' }); CourseOfferingSection.belongsTo(CourseOffering, { foreignKey: 'offeringId', as: 'offering' });
Program.hasMany(ProgrammeCohort, { foreignKey: 'programId', as: 'cohorts' }); ProgrammeCohort.belongsTo(Program, { foreignKey: 'programId', as: 'program' });
CurriculumVersion.hasMany(ProgrammeCohort, { foreignKey: 'curriculumVersionId', as: 'cohorts' }); ProgrammeCohort.belongsTo(CurriculumVersion, { foreignKey: 'curriculumVersionId', as: 'curriculumVersion' });
AdmissionSession.hasMany(ProgrammeCohort, { foreignKey: 'admissionSessionId', as: 'cohorts' }); ProgrammeCohort.belongsTo(AdmissionSession, { foreignKey: 'admissionSessionId', as: 'admissionSession' });
Semester.hasMany(ProgrammeCohort, { foreignKey: 'entrySemesterId', as: 'enteringCohorts' }); ProgrammeCohort.belongsTo(Semester, { foreignKey: 'entrySemesterId', as: 'entrySemester' });
ProgrammeCohort.belongsTo(Semester, { foreignKey: 'expectedCompletionSemesterId', as: 'expectedCompletionSemester' });
ProgrammeCohort.hasMany(ProgrammeCohortSection, { foreignKey: 'cohortId', as: 'sections' });
ProgrammeCohortSection.belongsTo(ProgrammeCohort, { foreignKey: 'cohortId', as: 'cohort' });
Program.hasMany(ProgrammePathway, { foreignKey: 'toProgramId', as: 'incomingPathways' }); ProgrammePathway.belongsTo(Program, { foreignKey: 'toProgramId', as: 'toProgram' });
Program.hasMany(ProgrammePathway, { foreignKey: 'fromProgramId', as: 'outgoingPathways' }); ProgrammePathway.belongsTo(Program, { foreignKey: 'fromProgramId', as: 'fromProgram' });
AcademicYear.hasMany(AdmissionSession, { foreignKey: 'academicYearId', as: 'admissionSessions' }); AdmissionSession.belongsTo(AcademicYear, { foreignKey: 'academicYearId', as: 'academicYearRecord' });
Semester.hasMany(AdmissionSession, { foreignKey: 'intakeSemesterId', as: 'intakeSessions' }); AdmissionSession.belongsTo(Semester, { foreignKey: 'intakeSemesterId', as: 'intakeSemester' });
CurriculumVersion.hasMany(ProgramAdmissionSession, { foreignKey: 'curriculumVersionId', as: 'admissionOfferings' }); ProgramAdmissionSession.belongsTo(CurriculumVersion, { foreignKey: 'curriculumVersionId', as: 'curriculumVersion' });
Program.hasMany(ProgrammeRequirement, { foreignKey: 'programId', as: 'requirements' }); ProgrammeRequirement.belongsTo(Program, { foreignKey: 'programId', as: 'program' });
CurriculumVersion.hasMany(ProgrammeRequirement, { foreignKey: 'curriculumVersionId', as: 'requirements' }); ProgrammeRequirement.belongsTo(CurriculumVersion, { foreignKey: 'curriculumVersionId', as: 'curriculumVersion' });
ProgrammeRequirement.hasMany(ProgrammeRequirementCourse, { foreignKey: 'requirementId', as: 'courses' }); ProgrammeRequirementCourse.belongsTo(ProgrammeRequirement, { foreignKey: 'requirementId', as: 'requirement' });
ProgrammeRequirementCourse.belongsTo(Course, { foreignKey: 'courseId', as: 'course' }); ProgrammeRequirementCourse.belongsTo(CurriculumElectiveGroup, { foreignKey: 'electiveGroupId', as: 'electiveGroup' });
Program.hasMany(ProgramLearningOutcome, { foreignKey: 'programId', as: 'learningOutcomes' }); ProgramLearningOutcome.belongsTo(Program, { foreignKey: 'programId', as: 'program' });
ProgramLearningOutcome.hasMany(CloPloMapping, { foreignKey: 'ploId', as: 'mappings' }); CloPloMapping.belongsTo(ProgramLearningOutcome, { foreignKey: 'ploId', as: 'plo' });

export { Degree };
