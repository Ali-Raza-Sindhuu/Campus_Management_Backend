import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { applySiteContent } from '../src/db/content/siteContent.js';

/** Website content pack (docs/02 §M10) — applied by `npm run migrate`; idempotent; never re-adds deleted items. */
const one = async (sql, replacements = {}) => (await sequelize.query(sql, { replacements, type: QueryTypes.SELECT }))[0];
let server;
let base;

describe('Site content pack', () => {
  before(async () => {
    await connectDatabase();
    await applySiteContent(sequelize);
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => { server?.close(); await sequelize.close(); });

  test('every public page has its content and photos', async () => {
    for (const slug of ['history', 'campus-life', 'research', 'hostel', 'transport', 'international-students', 'privacy', 'terms', 'image-credits']) {
      const page = await one('SELECT sections FROM cms_pages WHERE slug = :slug', { slug });
      assert.ok(page, `page ${slug} exists`);
      assert.ok((typeof page.sections === 'string' ? JSON.parse(page.sections) : page.sections).length > 0, `page ${slug} has sections`);
    }
    const missing = await one(`SELECT
      (SELECT COUNT(*) FROM leadership_profiles WHERE photo_url IS NULL OR photo_url = '') AS leaders,
      (SELECT COUNT(*) FROM testimonials WHERE photo_url IS NULL OR photo_url = '') AS voices,
      (SELECT COUNT(*) FROM banners WHERE image_url IS NULL OR image_url = '') AS banners`);
    assert.deepEqual({ ...missing }, { leaders: 0, voices: 0, banners: 0 });
    const photo = await fetch(`${base}/media/site/people/tariq-mahmood.jpg`);
    assert.equal(photo.status, 200);
    assert.match(photo.headers.get('content-type'), /jpeg/);
  });

  test('a second run adds nothing, and a deleted item stays deleted', async () => {
    const again = await applySiteContent(sequelize);
    assert.equal(again.added, 0);
    const faq = await one("SELECT id, category, question, answer, sort_order, is_public FROM faqs WHERE question = 'Can I pay fees in instalments?'");
    assert.ok(faq);
    await sequelize.query('DELETE FROM faqs WHERE id = :id', { replacements: { id: faq.id } });
    try {
      assert.equal((await applySiteContent(sequelize)).added, 0);
      assert.equal(await one("SELECT id FROM faqs WHERE question = 'Can I pay fees in instalments?'"), undefined);
    } finally {
      await sequelize.query('INSERT INTO faqs (id, category, question, answer, sort_order, is_public) VALUES (:id, :category, :question, :answer, :sort, :pub)',
        { replacements: { id: faq.id, category: faq.category, question: faq.question, answer: faq.answer, sort: faq.sort_order, pub: faq.is_public } });
    }
  });
});
