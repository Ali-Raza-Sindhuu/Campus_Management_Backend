import PDFDocument from 'pdfkit';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../db/connection.js';
import { transcript } from './academicAssessmentResultService.js';

type Row = Record<string, unknown>;

interface TranscriptPdfSnapshot {
  student: {
    student_name: string;
    email: string | null;
    student_number: string | null;
    program_code: string | null;
    program_name: string | null;
  };
  terms: Row[];
}

function display(value: unknown): string {
  return value == null || value === '' ? 'N/A' : String(value);
}

function addUnofficialFooter(document: PDFKit.PDFDocument, generatedAt: string): void {
  const y = document.y;
  const x = document.x;
  const footerY = document.page.height - document.page.margins.bottom - 14;
  document
    .font('Helvetica-Bold')
    .fontSize(9)
    .fillColor('#8b1e1e')
    .text(`UNOFFICIAL | Generated ${generatedAt}`, document.page.margins.left, footerY, {
      width: document.page.width - document.page.margins.left - document.page.margins.right,
      align: 'center',
      lineBreak: false,
    });
  document.y = y;
  document.x = x;
}

function ensureSpace(document: PDFKit.PDFDocument, height: number): void {
  if (document.y + height > document.page.height - document.page.margins.bottom - 20) {
    document.addPage();
    document.x = document.page.margins.left;
  }
}

export async function renderUnofficialTranscriptPdf(
  snapshot: TranscriptPdfSnapshot,
  generatedAt = new Date(),
): Promise<Buffer> {
  const timestamp = generatedAt.toISOString();
  const document = new PDFDocument({ size: 'A4', margin: 48, compress: false });
  const chunks: Buffer[] = [];

  return new Promise<Buffer>((resolve, reject) => {
    document.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    document.once('error', reject);
    document.once('end', () => resolve(Buffer.concat(chunks)));
    document.on('pageAdded', () => addUnofficialFooter(document, timestamp));
    addUnofficialFooter(document, timestamp);

    document.fillColor('#172033').font('Helvetica-Bold').fontSize(20).text('Academic Transcript');
    document.moveDown(0.25);
    document.fillColor('#8b1e1e').fontSize(11).text('UNOFFICIAL');
    document.moveDown(0.8);

    document.fillColor('#172033').font('Helvetica-Bold').fontSize(11).text('Student Information');
    document.font('Helvetica').fontSize(10);
    document.text(`Name: ${display(snapshot.student.student_name)}`);
    document.text(`Student ID: ${display(snapshot.student.student_number)}`);
    document.text(`Email: ${display(snapshot.student.email)}`);
    document.text(`Program: ${display(snapshot.student.program_name)} (${display(snapshot.student.program_code)})`);
    document.moveDown(0.8);

    const terms = new Map<string, Row[]>();
    for (const row of snapshot.terms) {
      const key = String(row.semester_id ?? 'unknown');
      terms.set(key, [...(terms.get(key) ?? []), row]);
    }

    if (!terms.size) {
      document.font('Helvetica').fontSize(10).text('No published results are available.');
    }

    for (const rows of terms.values()) {
      const first = rows[0];
      ensureSpace(document, 70);
      document.fillColor('#172033').font('Helvetica-Bold').fontSize(12)
        .text(`${display(first.code)} - ${display(first.name)}`);
      document.font('Helvetica').fontSize(9)
        .text(`Term GPA: ${display(first.term_gpa)}    CGPA: ${display(first.cgpa)}`);
      document.moveDown(0.3);

      const left = document.page.margins.left;
      const columns = [
        { title: 'Course', x: left, width: 250 },
        { title: 'Grade', x: left + 255, width: 55 },
        { title: 'Credits', x: left + 315, width: 50 },
        { title: 'Points', x: left + 370, width: 55 },
        { title: 'Marks', x: left + 430, width: 65 },
      ];
      const drawRow = (values: string[], bold = false): void => {
        ensureSpace(document, 18);
        const rowY = document.y;
        document.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('#172033');
        columns.forEach((column, index) => {
          document.text(values[index], column.x, rowY, { width: column.width, lineBreak: false });
        });
        document.y = rowY + 14;
        document.x = left;
      };
      drawRow(columns.map((column) => column.title), true);
      for (const row of rows) {
        drawRow([
          `${display(row.course_code)} - ${display(row.course_name)}`,
          display(row.letter_grade),
          display(row.credits),
          display(row.grade_points),
          display(row.total_marks),
        ]);
      }
      document.moveDown(0.7);
    }

    const latestCgpa = snapshot.terms.length ? snapshot.terms[snapshot.terms.length - 1].cgpa : null;
    document.font('Helvetica-Bold').fontSize(11).text(`Cumulative GPA (CGPA): ${display(latestCgpa)}`);
    document.end();
  });
}

export async function generateUnofficialTranscriptPdf(
  studentUserId: number,
  generatedAt = new Date(),
): Promise<Buffer> {
  const [student] = await sequelize.query<Row>(`SELECT
      COALESCE(NULLIF(CONCAT_WS(' ', sp.first_name, sp.middle_name, sp.last_name), ''), u.name) student_name,
      u.email,
      COALESCE(ar.student_number, su.student_number, su.roll_number) student_number,
      p.code program_code,
      p.name program_name
    FROM users u
    LEFT JOIN student_profiles sp ON sp.user_id = u.id
    LEFT JOIN students_user su ON su.user_id = u.id
    LEFT JOIN student_admission_records ar ON ar.student_user_id = u.id
    LEFT JOIN programs p ON p.id = ar.program_id
    WHERE u.id = :studentUserId
    ORDER BY ar.id DESC LIMIT 1`, {
    replacements: { studentUserId },
    type: QueryTypes.SELECT,
  });
  if (!student) throw Object.assign(new Error('Student not found'), { status: 404 });

  const publishedTranscript = await transcript(studentUserId);
  return renderUnofficialTranscriptPdf({
    student: {
      student_name: String(student.student_name ?? ''),
      email: student.email == null ? null : String(student.email),
      student_number: student.student_number == null ? null : String(student.student_number),
      program_code: student.program_code == null ? null : String(student.program_code),
      program_name: student.program_name == null ? null : String(student.program_name),
    },
    terms: publishedTranscript.terms as Row[],
  }, generatedAt);
}
