/**
 * What the stage of a term allows (docs/13 §5.1).
 * S1: offerings are planned before teaching starts. S9: sections are staffed and scheduled before exams start.
 */
export const PLANNING_STAGES = ['planned', 'registration'];
export const OPEN_TERM = ['planned', 'registration', 'in_progress'];

const WORDS = {
  planned: 'is still being planned', registration: 'is open for registration', in_progress: 'is being taught',
  exams: 'is in its exam period', result_pending: 'is waiting for its results', closed: 'is closed',
};
/** "FA26 is in its exam period" */
export const stageOf = (code, status) => `${code} ${WORDS[status] ?? `is ${status}`}`;
