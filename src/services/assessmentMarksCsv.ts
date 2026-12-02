import { TextDecoder } from 'node:util';

export type MarksIdentifierType =
  | 'student_number'
  | 'roll_number'
  | 'student_user_id'
  | 'registration_id'
  | 'any';

export interface ParsedAssessmentMarksRow {
  rowNumber: number;
  identifier: string;
  marks: string;
  parseError?: string;
}

export interface ParsedAssessmentMarksCsv {
  identifierType: MarksIdentifierType;
  rows: ParsedAssessmentMarksRow[];
}

interface CsvRecord {
  rowNumber: number;
  fields: string[];
}

export class MarksCsvFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MarksCsvFormatError';
  }
}

function nextLineIndex(text: string, index: number): number {
  return text[index] === '\r' && text[index + 1] === '\n' ? index + 2 : index + 1;
}

function parseRecords(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let insideQuotes = false;
  let afterQuote = false;
  let line = 1;
  let rowNumber = 1;

  const finishRecord = () => {
    fields.push(field);
    if (fields.some((value) => value.trim() !== '')) records.push({ rowNumber, fields });
    fields = [];
    field = '';
    afterQuote = false;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (insideQuotes) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          insideQuotes = false;
          afterQuote = true;
        }
      } else if (character === '\r' || character === '\n') {
        field += '\n';
        index = nextLineIndex(text, index) - 1;
        line += 1;
      } else {
        field += character;
      }
      continue;
    }

    if (afterQuote) {
      if (character === ',') {
        fields.push(field);
        field = '';
        afterQuote = false;
      } else if (character === '\r' || character === '\n') {
        finishRecord();
        index = nextLineIndex(text, index) - 1;
        line += 1;
        rowNumber = line;
      } else if (character !== ' ' && character !== '\t') {
        throw new MarksCsvFormatError(`Unexpected character after a quoted field on line ${line}`);
      }
      continue;
    }

    if (character === ',' ) {
      fields.push(field);
      field = '';
    } else if (character === '\r' || character === '\n') {
      finishRecord();
      index = nextLineIndex(text, index) - 1;
      line += 1;
      rowNumber = line;
    } else if (character === '"' && field.length === 0) {
      insideQuotes = true;
    } else if (character === '"') {
      throw new MarksCsvFormatError(`Unexpected quote on line ${line}`);
    } else {
      field += character;
    }
  }

  if (insideQuotes) throw new MarksCsvFormatError(`Unclosed quoted field starting on or before line ${rowNumber}`);
  if (field.length || fields.length) finishRecord();
  return records;
}

function headerName(value: string): string {
  return value.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function identifierType(value: string): MarksIdentifierType | undefined {
  if (['student_number', 'registration_no', 'registration_number', 'student_no'].includes(value)) return 'student_number';
  if (['roll_number', 'roll_no'].includes(value)) return 'roll_number';
  if (['student_id', 'student_user_id', 'user_id', 'id'].includes(value)) return 'student_user_id';
  if (['registration_id', 'course_registration_id'].includes(value)) return 'registration_id';
  if (['student_identifier', 'identifier'].includes(value)) return 'any';
  return undefined;
}

export function parseAssessmentMarksCsv(buffer: Buffer): ParsedAssessmentMarksCsv {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new MarksCsvFormatError('CSV file must contain valid UTF-8 text');
  }
  if (text.includes('\0')) throw new MarksCsvFormatError('CSV file contains invalid binary data');

  const records = parseRecords(text.replace(/^\uFEFF/, ''));
  if (!records.length) throw new MarksCsvFormatError('CSV file is empty');

  const headers = records[0].fields.map(headerName);
  if (headers.length !== 2 || new Set(headers).size !== headers.length) {
    throw new MarksCsvFormatError('CSV must have exactly two distinct columns: a student identifier and marks');
  }
  const marksIndex = headers.indexOf('marks');
  const identifierIndex = marksIndex === 0 ? 1 : marksIndex === 1 ? 0 : -1;
  const type = identifierIndex < 0 ? undefined : identifierType(headers[identifierIndex]);
  if (marksIndex < 0 || type === undefined) {
    throw new MarksCsvFormatError('CSV headers must include a supported student identifier and a marks column');
  }

  const rows = records.slice(1).map(({ rowNumber, fields }): ParsedAssessmentMarksRow => ({
    rowNumber,
    identifier: fields[identifierIndex]?.trim() ?? '',
    marks: fields[marksIndex]?.trim() ?? '',
    ...(fields.length !== 2 ? { parseError: 'Expected exactly two columns' } : {}),
  }));
  if (!rows.length) throw new MarksCsvFormatError('CSV must contain at least one data row');
  if (rows.length > 10_000) throw new MarksCsvFormatError('CSV cannot contain more than 10000 data rows');
  return { identifierType: type, rows };
}
