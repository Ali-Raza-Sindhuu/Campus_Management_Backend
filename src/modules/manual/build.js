import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MODULES } from './content/index.js';
import { production } from './production.js';

/** Pictures of the real screens, one per feature id (docs/13 §15). */
export const SCREENS = fileURLToPath(new URL('./screens/', import.meta.url));
const pictures = new Set(readdirSync(SCREENS).filter((name) => name.endsWith('.webp')).map((name) => name.slice(0, -5)));

/** Turns the per-module entries into the payloads. Flows and forms are maps keyed by feature id. */
const features = [];
const flows = {};
const forms = {};
for (const { group, items } of MODULES) {
  for (const { form, flow, ...definition } of items) {
    const picture = pictures.has(definition.id);
    // The buttons of the screen, without the one that only closes the form.
    const actions = (form?.actions ?? []).filter((action) => !['Cancel', 'Back'].includes(action));
    const feature = { group, permission: null, ...definition, actions, picture };
    if (!picture && form) feature.sample = { ...form.data, action: form.actions.at(-1) ?? null };
    features.push(feature);
    if (flow) flows[feature.id] = { title: `${feature.name} flow`, returnLabel: '', ...flow };
    if (form) {
      forms[feature.id] = {
        id: feature.id, title: feature.name, group, picture, where: `${group} › ${feature.name}`, path: feature.path, permission: feature.permission,
        purpose: feature.description, instructions: feature.steps, rule: feature.note, ...form,
      };
    }
  }
}

const used = new Set(production.steps.flatMap((step) => step.screens));

export const manual = {
  revision: '2026-12-30',
  modules: MODULES.map((module) => module.group),
  covers: Object.fromEntries(MODULES.map((module) => [module.group, `/media/site/${module.photo}.jpg`])),
  features, flows, forms, pictures,
  production: { production, features: features.filter((feature) => used.has(feature.id)) },
};
