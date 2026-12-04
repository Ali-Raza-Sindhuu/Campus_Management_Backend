import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { QueryInterface, Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { up as addResultAttribution, down as removeResultAttribution } from '../../../../db/migrations/348-assessment-result-accountability.js';
import { type AssessmentMarksImportReport, importAssessmentMarks, enterMarks, computeResults, transitionResult, listResultApprovalQueue, searchAcademicStudents } from '../services/academicAssessmentResultService.js';
import { parseAssessmentMarksCsv, MarksCsvFormatError } from '../services/assessmentMarksCsv.js';
import { importMarks as importMarksController } from '../controllers/academicAssessmentResultController.js';
import {
  GradeScale,
  GradingAssignment,
  GradingSystem,
  GradingSystemVersion,
  ProgrammeGradingAssignment,
  ProgrammeGradingAssignmentScope,
} from '../../../../models/index.js';
import { SectionInstructor } from '../../../hr/index.js';

type StudentFixture = {
  student_user_id: number;
  student_number: string;
  roll_number: string;
  profile_student_number?: string;
  profile_roll_number?: string;
};

type RegistrationFixture = {
  registration_id: number;
  student_user_id: number;
  result_status?: string | null;
};

const registeredStudents: StudentFixture[] = [
  { student_user_id: 1001, student_number: 'S-1001', roll_number: 'R-1001', profile_student_number: 'S-1001', profile_roll_number: 'R-1001' },
  { student_user_id: 1002, student_number: 'S-1002', roll_number: 'R-1002', profile_student_number: 'S-1002', profile_roll_number: 'R-1002' },
  { student_user_id: 1003, student_number: 'S-1003', roll_number: 'R-1003', profile_student_number: 'S-1003', profile_roll_number: 'R-1003' },
];

const registrations: RegistrationFixture[] = [
  { registration_id: 301, student_user_id: 1001, result_status: null },
  { registration_id: 302, student_user_id: 1002, result_status: null },
];

function httpResponse() {
  let statusCode = 200;
  let body: unknown;
  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    },
  };
  return { response: response as unknown as import('express').Response, get statusCode() { return statusCode; }, get body() { return body; } };
}

function importRequest(text: string, query: Record<string, string> = {}) {
  return {
    params: { componentId: '55' },
    query,
    file: { originalname: 'marks.csv', mimetype: 'text/csv', buffer: csv(text) },
    authenticatedUser: { id: 7 },
    authenticatedRole: { name: 'ADMIN' },
  } as unknown as import('express').Request;
}

function transactionMock(context: TestContext): void {
  context.mock.method(sequelize, 'transaction', async (_options, callback) =>
    callback({} as Transaction));
}

function importDatabaseMock(
  context: TestContext,
  options: {
    termStatus?: string;
    roster?: RegistrationFixture[];
    students?: StudentFixture[];
    teacherExists?: boolean;
    teacherOwnsSection?: boolean;
  } = {},
): { writes: Array<Record<string, unknown>>; audits: Array<Record<string, unknown>> } {
  transactionMock(context);
  const writes: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  context.mock.method(SectionInstructor, 'findOne', async () => options.teacherOwnsSection ? ({} as SectionInstructor) : null);
  context.mock.method(sequelize, 'query', async (sql, queryOptions) => {
    const replacements = (queryOptions?.replacements ?? {}) as Record<string, unknown>;
    if (sql.includes('FROM assessment_scheme_components c') && sql.includes('course_offering_sections')) {
      return options.termStatus === 'MISSING' ? [] : [{
        component_id: 55,
        max_marks: 100,
        section_id: 4,
        term_status: options.termStatus ?? 'GRADING',
      }];
    }
    if (sql.includes('FROM student_course_registrations r') && sql.includes('LEFT JOIN academic_result_records')) {
      return options.roster ?? registrations;
    }
    if (sql.includes('FROM users u') && sql.includes('WHERE u.id IN (:studentIds)')) {
      const ids = replacements.studentIds as number[];
      return registeredStudents.filter(({ student_user_id }) => ids.includes(student_user_id));
    }
    if (sql.includes('FROM users u') && sql.includes('LEFT JOIN students_user')) {
      return options.students ?? registeredStudents;
    }
    if (sql.includes('SELECT id FROM student_course_registrations WHERE id IN')) return [];
    if (sql.includes('SELECT e.id FROM teachers_user')) return options.teacherExists ? [{ id: 700 }] : [];
    if (sql.includes('INSERT INTO student_assessment_marks')) {
      writes.push(replacements);
      return [];
    }
    if (sql.includes('INSERT INTO audit_logs')) {
      audits.push({ replacements, transaction: queryOptions?.transaction });
      return [];
    }
    return [];
  });
  return { writes, audits };
}

function csv(text: string): Buffer {
  return Buffer.from(text, 'utf8');
}

test('result approval queue returns only submitted and approved results with student and section context', async (context) => {
  let query = '';
  context.mock.method(sequelize, 'query', async (sql) => {
    query = String(sql);
    return [{
      resultId: 31,
      studentName: 'Ada Student',
      sectionName: 'Discrete Mathematics - Section A',
      status: 'SUBMITTED',
    }] as never;
  });

  const queue = await listResultApprovalQueue();

  assert.match(query, /r\.status IN \('SUBMITTED', 'APPROVED'\)/);
  assert.match(query, /JOIN course_offering_sections cos/);
  assert.deepEqual(queue, [{
    resultId: 31,
    studentName: 'Ada Student',
    sectionName: 'Discrete Mathematics - Section A',
    status: 'SUBMITTED',
  }]);
});

test('student transcript search uses the SIS account table and bounds results', async (context) => {
  let query = '';
  let likeSearch = '';
  context.mock.method(sequelize, 'query', async (sql, options) => {
    query = String(sql);
    likeSearch = String(options?.replacements?.likeSearch);
    return [{ id: 23, name: 'Ada Student', studentNumber: 'S-23', rollNumber: 'R-23' }] as never;
  });

  const students = await searchAcademicStudents('Ada');

  assert.match(query, /JOIN students_user su ON su\.user_id = u\.id/);
  assert.match(query, /LIMIT 20/);
  assert.equal(likeSearch, '%Ada%');
  assert.equal(students[0]?.studentNumber, 'S-23');
});

test('CSV parser accepts supported identifiers and reports physical data row numbers', () => {
  const parsed = parseAssessmentMarksCsv(csv('\uFEFFstudent_number,marks\r\nS-1,98\r\n"S-2",87\r\n'));
  assert.equal(parsed.identifierType, 'student_number');
  assert.deepEqual(parsed.rows.map(({ rowNumber, identifier, marks }) => ({ rowNumber, identifier, marks })), [
    { rowNumber: 2, identifier: 'S-1', marks: '98' },
    { rowNumber: 3, identifier: 'S-2', marks: '87' },
  ]);
  assert.throws(() => parseAssessmentMarksCsv(csv('student_number,marks\n')), /at least one data row/);
  assert.throws(() => parseAssessmentMarksCsv(Buffer.from([0xff, 0xfe])), MarksCsvFormatError);
  assert.throws(() => parseAssessmentMarksCsv(csv('student_number,marks\nS-1,"88')), /Unclosed quoted field/);
});

test('valid marks import saves every row and dry-run validates without saving', async (context) => {
  const database = importDatabaseMock(context);
  const parsed = parseAssessmentMarksCsv(csv('student_number,marks\nS-1001,89\nS-1002,92'));

  const dryRun = await importAssessmentMarks(55, parsed.identifierType, parsed.rows, 7, true, { dryRun: true, partial: false });
  assert.equal(dryRun.validRows, 2);
  assert.equal(dryRun.savedRows, 0);
  assert.equal(database.writes.length, 0);

  const saved = await importAssessmentMarks(55, parsed.identifierType, parsed.rows, 7, true, { dryRun: false, partial: false });
  assert.equal(saved.savedRows, 2);
  assert.equal(database.writes.length, 2);
  assert.equal(database.audits.length, 1);
});

test('marks import endpoint exposes dry-run report and validation failures as a client error', async (context) => {
  const database = importDatabaseMock(context);
  const preview = httpResponse();
  await importMarksController(importRequest('student_number,marks\nS-1001,90', { dryRun: 'true' }), preview.response);
  assert.equal(preview.statusCode, 200);
  assert.equal((preview.body as { data: { dryRun: boolean } }).data.dryRun, true);
  assert.equal(database.writes.length, 0);

  const rejected = httpResponse();
  await importMarksController(importRequest('student_number,marks\nS-UNKNOWN,90'), rejected.response);
  assert.equal(rejected.statusCode, 422);
  assert.equal((rejected.body as { errors: { errors: Array<{ rowNumber: number }> } }).errors.errors[0].rowNumber, 2);
  assert.equal(database.writes.length, 0);
});

test('invalid rows report exact line numbers and prevent all-or-nothing imports from saving', async (context) => {
  const database = importDatabaseMock(context, {
    students: [...registeredStudents, { student_user_id: 1999, student_number: 'S-OUT', roll_number: 'R-OUT' }],
  });
  const parsed = parseAssessmentMarksCsv(csv('student_number,marks\nS-1001,90\nS-UNKNOWN,88\nS-1002,nope\nS-1002,70'));

  const report: AssessmentMarksImportReport = await importAssessmentMarks(
    55,
    parsed.identifierType,
    parsed.rows,
    7,
    true,
    { dryRun: false, partial: false },
  );
  assert.deepEqual(report.errors.map(({ rowNumber }) => rowNumber), [3, 4, 5]);
  assert.match(report.errors[0].message, /Unknown student/);
  assert.match(report.errors[1].message, /numeric/);
  assert.match(report.errors[2].message, /Duplicate/);
  assert.equal(report.savedRows, 0);
  assert.equal(database.writes.length, 0);
});

test('partial import saves valid rows and rejects marks above the component maximum', async (context) => {
  const database = importDatabaseMock(context);
  const parsed = parseAssessmentMarksCsv(csv('student_number,marks\nS-1001,101\nS-1002,75'));

  const report = await importAssessmentMarks(55, parsed.identifierType, parsed.rows, 7, true, {
    dryRun: false,
    partial: true,
  });

  assert.deepEqual(report.errors.map(({ rowNumber, message }) => ({ rowNumber, message })), [
    { rowNumber: 2, message: 'Marks must be between 0 and 100' },
  ]);
  assert.equal(report.savedRows, 1);
  assert.equal(database.writes.length, 1);
  assert.equal(database.writes[0].registrationId, 302);
});

test('section-owning teacher can import marks when the term is in grading', async (context) => {
  const database = importDatabaseMock(context, { teacherExists: true, teacherOwnsSection: true });
  const parsed = parseAssessmentMarksCsv(csv('student_number,marks\nS-1001,75'));

  const report = await importAssessmentMarks(55, parsed.identifierType, parsed.rows, 7, false, {
    dryRun: false,
    partial: false,
  });

  assert.equal(report.savedRows, 1);
  assert.equal(database.writes.length, 1);
});

test('import rejects students registered in another section, wrong term status, and non-owning teachers', async (context) => {
  const otherSectionDatabase = importDatabaseMock(context, {
    students: [...registeredStudents, { student_user_id: 1999, student_number: 'S-OUT', roll_number: 'R-OUT' }],
  });
  const parsed = parseAssessmentMarksCsv(csv('student_number,marks\nS-OUT,70'));
  const outsideSection = await importAssessmentMarks(55, parsed.identifierType, parsed.rows, 7, true, {
    dryRun: true,
    partial: false,
  });
  assert.match(outsideSection.errors[0].message, /not registered in this section/);
  assert.equal(otherSectionDatabase.writes.length, 0);

  importDatabaseMock(context, { termStatus: 'EXAMS' });
  await assert.rejects(
    importAssessmentMarks(55, parsed.identifierType, parsed.rows, 7, true, { dryRun: true, partial: false }),
    (error: unknown) => typeof error === 'object' && error !== null && 'status' in error && error.status === 409,
  );

  importDatabaseMock(context, { teacherExists: true, teacherOwnsSection: false });
  await assert.rejects(
    importAssessmentMarks(55, parsed.identifierType, parsed.rows, 7, false, { dryRun: true, partial: false }),
    (error: unknown) => typeof error === 'object' && error !== null && 'status' in error && error.status === 403,
  );
});

test('marks are locked for grid entry and import after result submission', async (context) => {
  transactionMock(context);
  const writeAttempts: string[] = [];
  context.mock.method(sequelize, 'query', async (sql) => {
    if (sql.includes('c.id component_id') && sql.includes('r.id = :registrationId')) {
      return [{ component_id: 55, max_marks: 100, section_id: 4, term_status: 'GRADING', student_user_id: 1001, result_status: 'SUBMITTED' }];
    }
    if (sql.includes('FROM assessment_scheme_components c') && sql.includes('course_offering_sections')) {
      return [{ component_id: 55, max_marks: 100, section_id: 4, term_status: 'GRADING' }];
    }
    if (sql.includes('INSERT INTO student_assessment_marks')) writeAttempts.push(sql);
    if (sql.includes('FROM student_course_registrations r') && sql.includes('LEFT JOIN academic_result_records')) {
      return [{ ...registrations[0], result_status: 'SUBMITTED' }];
    }
    if (sql.includes('FROM users u') && sql.includes('WHERE u.id IN (:studentIds)')) return [registeredStudents[0]];
    if (sql.includes('FROM users u') && sql.includes('LEFT JOIN students_user')) return [registeredStudents[0]];
    if (sql.includes('INSERT INTO audit_logs')) return [];
    return [];
  });

  await assert.rejects(enterMarks(55, 301, 80, 7, true), /locked after result submission/);
  const parsed = parseAssessmentMarksCsv(csv('student_number,marks\nS-1001,80'));
  const report = await importAssessmentMarks(55, parsed.identifierType, parsed.rows, 7, true, { dryRun: false, partial: true });

  assert.match(report.errors[0].message, /locked after result submission/);
  assert.equal(report.savedRows, 0);
  assert.equal(writeAttempts.length, 0);
});

test('result approval enforces independent compiler, submitter, and approver with rejection audit', async (context) => {
  transactionMock(context);
  const result = {
    id: 88,
    registration_id: 301,
    student_user_id: 1001,
    semester_id: 15,
    status: 'SUBMITTED',
    compiled_by: 7,
    submitted_by: 7,
    approved_by: null,
  };
  const audits: Array<{ options: unknown; values: unknown }> = [];
  context.mock.method(sequelize, 'query', async (sql, options) => {
    const replacements = options?.replacements as Record<string, unknown> | undefined;
    if (sql.includes('FROM academic_result_records WHERE id = :resultId')) return [{ ...result }];
    if (sql.includes('FROM student_course_registrations WHERE id = :registrationId')) return [{ id: 301 }];
    if (sql.includes('UPDATE academic_result_records SET status')) {
      Object.assign(result, {
        status: replacements?.next,
        submitted_by: replacements?.next === 'SUBMITTED' ? replacements.actorId : result.submitted_by,
        approved_by: replacements?.next === 'APPROVED' ? replacements.actorId : result.approved_by,
      });
      return [];
    }
    if (sql.includes('INSERT INTO audit_logs')) {
      audits.push({ options, values: replacements });
      return [];
    }
    return [];
  });

  await assert.rejects(transitionResult(88, 'APPROVED', 7), /approver must differ from the submitter/i);
  assert.equal(result.status, 'SUBMITTED');
  assert.equal(audits.length, 1);
  assert.equal((audits[0].values as Record<string, unknown>).action, 'ACADEMIC_RESULT_APPROVAL_REJECTED');
  assert.equal((audits[0].options as { transaction?: unknown }).transaction, undefined);

  await transitionResult(88, 'APPROVED', 8);
  assert.equal(result.status, 'APPROVED');
  assert.equal(result.approved_by, 8);
});

test('legacy submitted results without attribution are rejected and audited', async (context) => {
  transactionMock(context);
  context.mock.method(sequelize, 'query', async (sql, options) => {
    if (sql.includes('FROM academic_result_records WHERE id = :resultId')) {
      return [{ id: 89, registration_id: 302, status: 'SUBMITTED', compiled_by: null, submitted_by: null }];
    }
    if (sql.includes('INSERT INTO audit_logs')) {
      assert.equal(options?.transaction, undefined);
      return [];
    }
    return [];
  });

  await assert.rejects(transitionResult(89, 'APPROVED', 8), /requires recorded submitter and compiler attribution/);
});

test('grid entry, compilation, submission, independent approval, and publication remain connected', async (context) => {
  transactionMock(context);
  const result: Record<string, unknown> = {
    id: 88,
    registration_id: 301,
    student_user_id: 1001,
    semester_id: 15,
    status: 'DRAFT',
    compiled_by: null,
    submitted_by: null,
    approved_by: null,
  };
  const savedMarks: Array<Record<string, unknown>> = [];
  context.mock.method(GradingSystem, 'findAll', async () => [{
    id: 1,
    name: 'Default',
    status: 'ACTIVE',
    isActive: true,
  } as GradingSystem]);
  context.mock.method(GradingSystemVersion, 'findOne', async () => ({
    id: 3,
    gradingSystemId: 1,
    status: 'PUBLISHED',
  } as GradingSystemVersion));
  context.mock.method(GradingSystemVersion, 'findByPk', async () => ({
    id: 3,
    gradingSystemId: 1,
    status: 'PUBLISHED',
  } as GradingSystemVersion));
  context.mock.method(GradingSystem, 'findByPk', async () => ({
    id: 1,
    name: 'Default',
    status: 'ACTIVE',
    isActive: true,
  } as GradingSystem));
  context.mock.method(GradeScale, 'findAll', async () => [{
    grade: 'A',
    minimumPercentage: 0,
    maximumPercentage: 100,
    gradePoints: 4,
    isPassing: true,
    isSpecial: false,
  } as GradeScale]);
  context.mock.method(ProgrammeGradingAssignment, 'findOne', async () => null);
  context.mock.method(ProgrammeGradingAssignmentScope, 'findOne', async () => null);
  context.mock.method(GradingAssignment, 'findOne', async () => null);
  context.mock.method(sequelize, 'query', async (sql, options) => {
    const replacements = options?.replacements as Record<string, unknown> | undefined;
    if (sql.includes('c.id component_id') && sql.includes('r.id = :registrationId')) {
      return [{ component_id: 55, max_marks: 100, section_id: 4, term_status: 'GRADING', student_user_id: 1001, result_status: null }];
    }
    if (sql.includes('INSERT INTO student_assessment_marks')) {
      savedMarks.push(replacements ?? {});
      return [];
    }
    if (sql.includes('SELECT * FROM student_assessment_marks')) return savedMarks;
    if (sql.includes('SELECT c.id, c.weight_percent, c.max_marks')) return [{ id: 55, weight_percent: 100, max_marks: 100 }];
    if (sql.includes('SELECT id, student_user_id, semester_id, credits FROM student_course_registrations')) {
      return [{ id: 301, student_user_id: 1001, semester_id: 15, credits: 3 }];
    }
    if (sql.includes('SELECT component_id, marks_obtained FROM student_assessment_marks')) return [{ component_id: 55, marks_obtained: 88 }];
    if (sql.includes('SELECT co.program_id, co.curriculum_version_id')) return [{ program_id: null, curriculum_version_id: null, admission_session_id: null }];
    if (sql.includes('SELECT id, status FROM academic_result_records')) return result.id ? [{ id: 88, status: result.status }] : [];
    if (sql.includes('INSERT INTO academic_result_records')) {
      Object.assign(result, { id: 88, status: 'DRAFT', compiled_by: replacements?.actorId });
      return [];
    }
    if (sql.includes('FROM academic_result_records WHERE id = :resultId')) return [{ ...result }];
    if (sql.includes('FROM student_course_registrations WHERE id = :registrationId')) return [{ id: 301 }];
    if (sql.includes('UPDATE academic_result_records SET status')) {
      Object.assign(result, {
        status: replacements?.next,
        submitted_by: replacements?.next === 'SUBMITTED' ? replacements.actorId : result.submitted_by,
        approved_by: replacements?.next === 'APPROVED' ? replacements.actorId : result.approved_by,
      });
      return [];
    }
    if (sql.includes("WHERE r.student_user_id = :studentUserId AND r.semester_id = :semesterId AND r.status = 'PUBLISHED'")) {
      return [{ grade_points: 4, is_passing: 1, credits: 3 }];
    }
    if (sql.includes('SELECT credit_hours_attempted, term_gpa')) return [];
    if (sql.includes('INSERT INTO academic_student_term_records')) return [];
    if (sql.includes('INSERT INTO audit_logs')) return [];
    return [];
  });

  await enterMarks(55, 301, 88, 7, true);
  const compiled = await computeResults(4, 7);
  assert.equal(compiled[0].computedBy, 7);
  assert.equal(result.compiled_by, 7);
  await transitionResult(88, 'SUBMITTED', 7);
  await assert.rejects(transitionResult(88, 'APPROVED', 7), /differ from the submitter/i);
  await transitionResult(88, 'APPROVED', 8);
  await transitionResult(88, 'PUBLISHED', 9);

  assert.equal(result.status, 'PUBLISHED');
  assert.equal(result.submitted_by, 7);
  assert.equal(result.approved_by, 8);
});

test('migration adds nullable compiler/submitter references and removes them on rollback', async () => {
  const columns = new Map<string, Record<string, unknown>>();
  const added: Array<{ table: string; name: string; definition: Record<string, unknown> }> = [];
  const removed: string[] = [];
  const queryInterface = {
    describeTable: async (table: string) => columns.get(table) ?? {},
    addColumn: async (table: string, name: string, definition: Record<string, unknown>) => {
      added.push({ table, name, definition });
      columns.set(table, { ...(columns.get(table) ?? {}), [name]: definition });
    },
    getForeignKeyReferencesForTable: async () => [
      { constraintName: 'fk_compiled_by', columnName: 'compiled_by' },
      { constraintName: 'fk_submitted_by', columnName: 'submitted_by' },
    ],
    removeConstraint: async () => undefined,
    removeColumn: async (table: string, name: string) => {
      removed.push(name);
      const tableColumns = columns.get(table) ?? {};
      delete tableColumns[name];
    },
  };

  await addResultAttribution(queryInterface as unknown as QueryInterface);
  assert.deepEqual(added.map(({ name }) => name), ['compiled_by', 'submitted_by']);
  assert.ok(added.every(({ definition }) => definition.allowNull === true));
  await removeResultAttribution(queryInterface as unknown as QueryInterface);
  assert.deepEqual(removed, ['submitted_by', 'compiled_by']);
});
