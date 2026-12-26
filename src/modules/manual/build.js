import { MODULES } from './content/index.js';

/** Turns the per-module entries into the three payloads. Flows and forms are maps keyed by feature id. */
const features = [];
const flows = {};
const forms = {};
for (const { group, items } of MODULES) {
  for (const { form, flow, ...definition } of items) {
    const feature = { group, permission: null, ...definition };
    features.push(feature);
    if (flow) flows[feature.id] = { title: `${feature.name} flow`, returnLabel: '', ...flow };
    if (form) {
      forms[feature.id] = {
        id: feature.id, title: feature.name, where: `${group} › ${feature.name}`, path: feature.path, permission: feature.permission,
        purpose: feature.description, instructions: feature.steps, rule: feature.note, ...form,
      };
    }
  }
}

export const manual = { revision: '2026-12-26', modules: MODULES.map((module) => module.group), features, flows, forms };
