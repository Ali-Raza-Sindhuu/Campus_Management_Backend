import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { sequelize } from '../src/db/connection.js';
import { getTranscript } from '../src/controllers/academicAssessmentResultController.js';
import { downloadUnofficialTranscriptPdf } from '../src/controllers/studentAcademicController.js';
import { renderUnofficialTranscriptPdf } from '../src/services/studentTranscriptPdfService.js';

const publishedRows = [{
  semester_id: 2,
  code: '2026F',
  name: 'Fall 2026',
  term_gpa: 3.4,
  cgpa: 3.2,
  credit_hours_earned: 3,
  total_marks: 88,
  letter_grade: 'B+',
  grade_points: 3.3,
  is_passing: 1,
  course_code: 'CS101',
  course_name: 'Introduction to Computing',
  credits: 3,
}];

function transcriptDatabase(context: TestContext): string[] {
  const statements: string[] = [];
  context.mock.method(sequelize, 'query', async (sql) => {
    statements.push(sql);
    if (sql.includes('student_profiles sp')) {
      return [{
        student_name: 'Ada Student',
        email: 'ada@example.edu',
        student_number: 'S-1001',
        program_code: 'BS-CS',
        program_name: 'Computer Science',
      }];
    }
    if (sql.includes('SELECT sem.id semester_id')) return publishedRows;
    return [];
  });
  return statements;
}

function responseMock() {
  let statusCode = 200;
  let body: unknown;
  const headers = new Map<string, string>();
  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    send(value: unknown) {
      body = value;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    },
  };
  return {
    response: response as unknown as import('express').Response,
    get statusCode() { return statusCode; },
    get body() { return body; },
    headers,
  };
}

function decodedPdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  return [...raw.matchAll(/<([0-9a-f]+)>/gi)]
    .map((match) => Buffer.from(match[1], 'hex').toString('latin1'))
    .join(' ');
}

test('student PDF endpoint returns a valid unofficial PDF with only published transcript data', async (context) => {
  const statements = transcriptDatabase(context);
  const output = responseMock();
  await downloadUnofficialTranscriptPdf({
    params: {},
    authenticatedUser: { id: 1001 },
    authenticatedRole: { name: 'STUDENT' },
  } as unknown as import('express').Request, output.response);

  assert.equal(output.statusCode, 200, JSON.stringify(output.body));
  assert.equal(output.headers.get('content-type'), 'application/pdf');
  assert.match(output.headers.get('content-disposition') ?? '', /attachment; filename="unofficial-transcript-1001\.pdf"/);
  assert.ok(Buffer.isBuffer(output.body));
  const pdf = output.body as Buffer;
  assert.ok(pdf.length > 100);
  assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
  const text = decodedPdfText(pdf);
  const normalizedText = text.replace(/\s+/g, '');
  assert.match(normalizedText, /UNOFFICIAL/);
  assert.match(normalizedText, /AdaStudent/);
  assert.match(normalizedText, /ComputerScience/);
  assert.match(normalizedText, /CS101/);
  assert.match(normalizedText, /TermGPA:/);
  assert.match(normalizedText, /CGPA:/);
  assert.match(normalizedText, /Generated20\d{2}-\d{2}-\d{2}T/);
  const transcriptQuery = statements.find((sql) => sql.includes('SELECT sem.id semester_id'));
  assert.ok(transcriptQuery?.includes("r.status = 'PUBLISHED'"));
});

test('student cannot download another student’s transcript PDF', async (context) => {
  const statements = transcriptDatabase(context);
  const output = responseMock();
  await downloadUnofficialTranscriptPdf({
    params: { studentId: '1002' },
    authenticatedUser: { id: 1001 },
    authenticatedRole: { name: 'STUDENT' },
  } as unknown as import('express').Request, output.response);

  assert.equal(output.statusCode, 403);
  assert.deepEqual(statements, []);
});

test('existing transcript JSON endpoint keeps its published term data response', async (context) => {
  transcriptDatabase(context);
  const output = responseMock();
  await getTranscript({
    params: { studentId: '1001' },
    authenticatedUser: { id: 7 },
    authenticatedRole: { name: 'ADMIN' },
  } as unknown as import('express').Request, output.response);

  const payload = output.body as { success: boolean; data: { studentUserId: number; terms: Array<{ course_code: string; letter_grade: string }> } };
  assert.equal(output.statusCode, 200);
  assert.equal(payload.success, true);
  assert.equal(payload.data.studentUserId, 1001);
  assert.equal(payload.data.terms[0].course_code, 'CS101');
  assert.equal(payload.data.terms[0].letter_grade, 'B+');
});

test('long transcript PDF paginates without losing the unofficial footer', async () => {
  const rows = Array.from({ length: 90 }, (_, index) => ({
    semester_id: 2,
    code: '2026F',
    name: 'Fall 2026',
    term_gpa: 3.4,
    cgpa: 3.2,
    total_marks: 88,
    letter_grade: 'B+',
    grade_points: 3.3,
    course_code: `CS${String(index + 1).padStart(3, '0')}`,
    course_name: `Course ${index + 1}`,
    credits: 3,
  }));
  const pdf = await renderUnofficialTranscriptPdf({
    student: {
      student_name: 'Ada Student',
      email: 'ada@example.edu',
      student_number: 'S-1001',
      program_code: 'BS-CS',
      program_name: 'Computer Science',
    },
    terms: rows,
  }, new Date('2026-12-02T12:00:00.000Z'));

  assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length > 1);
  assert.match(decodedPdfText(pdf), /UNOFFICIAL/);
});
