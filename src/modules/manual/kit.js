/*
 * Builders for manual content (docs/13 A-981 … A-983). One `entry` is one feature with its example form and its flow:
 *   entry({ id, name, path, permission, description, steps, note, form: { sections, actions, data }, flow: { needs, stages, arrows, returnLabel } })
 * The form id is the feature id, so `need`/`stage`/`link` point at features by id. All example values are fictional.
 */
export const field = (label, value, kind = 'text', help = '') => ({ label, value, kind, help });
export const section = (title, fields) => ({ title, fields });
export const table = (columns, rows) => ({ columns, rows });
export const need = (title, form, note) => ({ title, form, note });
export const link = (title, form) => ({ title, form });
export const stage = (title, form, note, links = []) => ({ title, form, note, links });
export const entry = (definition) => definition;
