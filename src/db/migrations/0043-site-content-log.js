/**
 * Public-website content pack (docs/02 §M10 "Site content"). `npm run migrate` applies src/db/content/siteContent.js
 * after the schema migrations; this log records each content item once it has been placed, so an item that an
 * administrator later edits or deletes is never put back on the next deploy.
 */
export const up = [
  `CREATE TABLE IF NOT EXISTS site_content_log (
    item_key VARCHAR(190) NOT NULL PRIMARY KEY,
    applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

export const down = ['DROP TABLE IF EXISTS site_content_log'];
