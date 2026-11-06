import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Department, Degree, Program } from '../models/index.js';
import { finishDemoSeed, prepareDemoSeed } from './seedSafety.js';

const departments = [
  { code: 'CSE', name: 'Computer Science and Engineering', description: 'Illustrative computing department.' },
  { code: 'EEE', name: 'Electrical and Electronics Engineering', description: 'Illustrative engineering department.' },
  { code: 'BBA', name: 'Business Administration', description: 'Illustrative business department.' },
  { code: 'SCI', name: 'Natural Sciences', description: 'Illustrative natural sciences department.' },
  { code: 'SOC', name: 'Social Sciences', description: 'Illustrative social sciences department.' },
];

const degrees = [
  { abbreviation: 'BS', name: 'Bachelor of Science', typicalDuration: '4 years' },
  { abbreviation: 'BBA', name: 'Bachelor of Business Administration', typicalDuration: '4 years' },
  { abbreviation: 'MS', name: 'Master of Science', typicalDuration: '2 years' },
  { abbreviation: 'MBA', name: 'Master of Business Administration', typicalDuration: '2 years' },
];

const programs = [
  { code: 'BSCS', name: 'BS Computer Science', department: 'CSE', degree: 'BS', duration: '4 years', creditHours: 132 },
  { code: 'BSSE', name: 'BS Software Engineering', department: 'CSE', degree: 'BS', duration: '4 years', creditHours: 132 },
  { code: 'BSAI', name: 'BS Artificial Intelligence', department: 'CSE', degree: 'BS', duration: '4 years', creditHours: 132 },
  { code: 'BSIT', name: 'BS Information Technology', department: 'CSE', degree: 'BS', duration: '4 years', creditHours: 132 },
  { code: 'BBA01', name: 'Bachelor of Business Administration', department: 'BBA', degree: 'BBA', duration: '4 years', creditHours: 126 },
  { code: 'BSEE', name: 'BS Electrical Engineering', department: 'EEE', degree: 'BS', duration: '4 years', creditHours: 136 },
  { code: 'MSCS', name: 'MS Computer Science', department: 'CSE', degree: 'MS', duration: '2 years', creditHours: 30 },
  { code: 'MSAI', name: 'MS Artificial Intelligence', department: 'CSE', degree: 'MS', duration: '2 years', creditHours: 30 },
  { code: 'MBA01', name: 'Master of Business Administration', department: 'BBA', degree: 'MBA', duration: '2 years', creditHours: 30 },
];

export async function seedPublicData(): Promise<{ departments: number; degrees: number; programs: number }> {
  const departmentRows = new Map<string, Department>();
  for (const item of departments) {
    const [row] = await Department.findOrCreate({ where: { code: item.code }, defaults: { ...item, isActive: true } });
    departmentRows.set(item.code, row);
  }
  const degreeRows = new Map<string, Degree>();
  for (const item of degrees) {
    const [row] = await Degree.findOrCreate({ where: { abbreviation: item.abbreviation }, defaults: { ...item, isActive: true } });
    degreeRows.set(item.abbreviation, row);
  }
  for (const item of programs) {
    const department = departmentRows.get(item.department);
    const degree = degreeRows.get(item.degree);
    if (!department || !degree) throw new Error(`Missing seed dependency for ${item.code}`);
    await Program.findOrCreate({ where: { code: item.code }, defaults: { code: item.code, name: item.name, departmentId: department.id, degreeId: degree.id, duration: item.duration, creditHours: item.creditHours, isActive: true } });
  }
  return { departments: departments.length, degrees: degrees.length, programs: programs.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await prepareDemoSeed();
  try { console.log(JSON.stringify(await seedPublicData())); } finally { await finishDemoSeed(); }
}
