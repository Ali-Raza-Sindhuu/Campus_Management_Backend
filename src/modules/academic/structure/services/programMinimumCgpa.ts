import type { DegreeLevel, Program } from '../../../../models/index.js';

export function effectiveProgramMinimumCgpa(
  programMinimum: number | null | undefined,
  degreeLevelMinimum: number | null | undefined,
): number | null {
  return programMinimum ?? degreeLevelMinimum ?? null;
}

export function resolveProgramMinimumCgpa(
  degreeLevel: Pick<DegreeLevel, 'minGraduationCgpa'>,
  override?: number | null,
): number | null {
  const degreeMinimum = degreeLevel.minGraduationCgpa;
  if (override == null) return degreeMinimum;
  if (degreeMinimum != null && override < degreeMinimum) {
    throw new RangeError(`Minimum CGPA cannot be below the degree-level minimum of ${degreeMinimum.toFixed(2)}`);
  }
  return override;
}

export function programMinimumCgpa(
  program: Pick<Program, 'minGraduationCgpa'> & {
    degreeLevel?: Pick<DegreeLevel, 'minGraduationCgpa'> | null;
  },
): number | null {
  return effectiveProgramMinimumCgpa(
    program.minGraduationCgpa,
    program.degreeLevel?.minGraduationCgpa,
  );
}
