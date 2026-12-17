/**
 * Term planning — docs/02 M05, docs/13 §5.0 (rules T1–T14).
 * A term owns its key dates; the calendar entries for them (classes begin, midterms, finals, results …) are generated
 * from the term and marked with `term_milestone`, so the calendar can never disagree with the term.
 */
export const up = [
  `ALTER TABLE calendar_events
    ADD COLUMN term_milestone VARCHAR(30) NULL AFTER term_id,
    ADD UNIQUE KEY uq_calendar_term_milestone (term_id, term_milestone)`,
];

export const down = [
  'ALTER TABLE calendar_events DROP INDEX uq_calendar_term_milestone, DROP COLUMN term_milestone',
];
