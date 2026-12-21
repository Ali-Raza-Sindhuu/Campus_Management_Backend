import { applySiteContent } from '../content/siteContent.js';

/**
 * Website content pack (src/db/content/siteContent.js), also applied by `npm run migrate`. Run again here so photos
 * reach the demo faculties, programmes and buildings that earlier seeds create. Safe to re-run; production-safe.
 */
export const productionSafe = true;

export async function run(sequelize) {
  const content = await applySiteContent(sequelize);
  console.log(`  website content: ${content.added} added, ${content.updated} updated, ${content.files} photos copied`);
}
