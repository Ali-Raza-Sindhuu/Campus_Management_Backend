import { cp, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { insert } from './helpers.js';

/**
 * Public-website photos (2026-12-18). Real, openly licensed photos from Wikimedia Commons, chosen per record
 * by what the record represents. Files live in ./assets/site (versioned) and are copied to
 * <PUBLIC_STORAGE_DIR>/site, which the API serves at /media/site/<name>.jpg. Credits: ./assets/site/credits.json,
 * published as the CMS page `image-credits`.
 *
 * Safe to re-run. A column is only filled when it is empty or still holds a seeded/demo image
 * (/media/site/…, /images/…), so an image uploaded through the admin panel is never overwritten.
 */
export const productionSafe = false;

const here = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.join(here, 'assets', 'site');

/** table → key column → image column → { key: photo } */
const ASSIGNMENTS = [
  ['faculties', 'code', 'hero_image_url', {
    FEC: 'computer-lab-class', FBM: 'meeting-room', FSC: 'science-instruments', FSSH: 'reading-books', FHS: 'nurse-checkup',
  }],
  ['departments', 'code', 'hero_image_url', {
    CS: 'computer-lab', SE: 'dev-workspace', EE: 'oscilloscope-bench', BA: 'seminar', AF: 'ledger', MATH: 'chalkboard-equations',
    PHY: 'optics-lab', ENG: 'library-hall', PSY: 'counselling', PH: 'health-worker', 'CRL-001': 'gavel', DS: 'server-aisle',
  }],
  ['programs', 'code', 'hero_image_url', {
    BSCS: 'computer-lab', BSAI: 'robot-hand', BSSE: 'dev-workspace', BSEE: 'circuit-board', BBA: 'meeting-room', BSAF: 'calculator',
    BSMATH: 'lecture-chalkboards', BSPHY: 'optics-lab', BSENG: 'reading-books', BSPSY: 'counselling', BSPH: 'health-worker',
    MSCS: 'computing-hall', MBA: 'team-meeting', PHDCS: 'robot-head', BSDS: 'server-aisle',
  }],
  ['buildings', 'code', 'photo_url', {
    CSB: 'computer-lab-rows', ENG: 'engineering-hall', BUS: 'seminar-room-modern', SCI: 'research-lab', HUM: 'classroom',
    LIB: 'reading-room', ADM: 'open-office', AUD: 'auditorium', SPC: 'cricket-match', BH1: 'residence-halls', GH1: 'residence-block',
    MED: 'clinic-waiting', CAF: 'dining-hall', MSQ: 'prayer-hall', ICT: 'technology-park',
  }],
  ['banners', 'title', 'image_url', {
    'Shape what comes next': 'campus-courtyard', 'Ideas that leave the lab': 'research-lab', 'A campus that feels like home': 'campus-lawn',
  }],
  ['posts', 'slug', 'cover_image_url', {
    'nbu-ranked-among-top-10-young-universities': 'degree-ceremony', 'ai-lab-wins-national-grant': 'robot-hand',
    'students-win-national-hackathon': 'hackathon', 'new-innovation-park-announced': 'glass-building',
    'psychology-clinic-opens': 'counselling', 'uk-exchange-partnership': 'airport-terminal',
    'spring-2027-admissions-open': 'lecture-theatre', 'fall-2026-final-exam-schedule': 'exam-hall',
    'open-house-spring-2027': 'expo-hall', 'ai-for-good-symposium': 'symposium', 'career-fair-2027': 'career-fair',
    'annual-sports-gala': 'batsman', 'literary-festival': 'author-reading', 'convocation-2026': 'graduate',
  }],
  ['cms_pages', 'slug', 'hero_image_url', {
    history: 'archive-building', 'campus-life': 'coworking', research: 'research-lab', hostel: 'residence-halls',
    transport: 'coach-bus', 'international-students': 'departures-hall',
  }],
];

const urlOf = (photo) => `/media/site/${photo}.jpg`;

async function creditsPage(sequelize, credits) {
  const usedFor = {};
  for (const [table, , , map] of ASSIGNMENTS) {
    for (const [key, photo] of Object.entries(map)) (usedFor[photo] ??= []).push(`${table.replace('_', ' ')}: ${key}`);
  }
  const rows = Object.entries(credits).sort(([a], [b]) => a.localeCompare(b))
    .map(([photo, credit]) => [credit.title, credit.author, credit.license, (usedFor[photo] ?? []).join(', ')]);
  return {
    slug: 'image-credits',
    title: 'Image credits',
    subtitle: 'Photos on this website come from Wikimedia Commons and are used under the licences below.',
    sections: [
      { type: 'text', title: 'About these photos', text: 'Each photo was resized and compressed for the web; nothing else was changed. Photos marked CC BY or CC BY-SA may be reused under the same licence with credit to the author named here. The original file and its full licence text are on Wikimedia Commons under the file name shown.' },
      { type: 'table', title: 'Photo credits', columns: ['Wikimedia Commons file', 'Author', 'Licence', 'Used for'], rows },
    ],
    status: 'published',
    publishedAt: new Date(),
  };
}

export async function run(sequelize) {
  const target = path.join(path.resolve(config.storage.publicDirectory), 'site');
  await mkdir(target, { recursive: true });
  await cp(ASSETS, target, { recursive: true, filter: (source) => !source.endsWith('credits.json') });

  let updated = 0;
  for (const [table, keyColumn, imageColumn, map] of ASSIGNMENTS) {
    for (const [key, photo] of Object.entries(map)) {
      const [, meta] = await sequelize.query(
        `UPDATE ${table} SET ${imageColumn} = ? WHERE ${keyColumn} = ?
           AND (${imageColumn} IS NULL OR ${imageColumn} = '' OR ${imageColumn} LIKE '/media/site/%' OR ${imageColumn} LIKE '/images/%')`,
        { replacements: [urlOf(photo), key] },
      );
      updated += meta?.affectedRows ?? 0;
    }
  }

  const credits = JSON.parse(await readFile(path.join(ASSETS, 'credits.json'), 'utf8'));
  const page = await creditsPage(sequelize, credits);
  const existing = await sequelize.query('SELECT id FROM cms_pages WHERE slug = ?', { replacements: [page.slug], type: QueryTypes.SELECT });
  if (existing.length) {
    await sequelize.query('UPDATE cms_pages SET title = ?, subtitle = ?, sections = ? WHERE slug = ?',
      { replacements: [page.title, page.subtitle, JSON.stringify(page.sections), page.slug] });
  } else {
    await insert(sequelize, 'cms_pages', page);
  }
  console.log(`  public images: ${Object.keys(credits).length} photos copied to ${target}, ${updated} rows updated`);
}
