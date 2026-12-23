/** Website admin v3.7 — docs/13 §13.0 rules WB1–WB8: page drafts and versions, post source text, photo library, message handling. */
const ENGINE = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';
export const up = [
  'ALTER TABLE cms_pages ADD COLUMN draft LONGTEXT NULL AFTER sections, ADD COLUMN draft_at DATETIME(3) NULL AFTER draft, ADD COLUMN draft_by BIGINT UNSIGNED NULL AFTER draft_at',
  `CREATE TABLE cms_page_versions (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, page_id BIGINT UNSIGNED NOT NULL, content LONGTEXT NOT NULL, published_by BIGINT UNSIGNED NULL, published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY ix_cms_page_versions (page_id, id), CONSTRAINT fk_cms_page_versions_page FOREIGN KEY (page_id) REFERENCES cms_pages(id) ON DELETE CASCADE) ${ENGINE}`,
  'ALTER TABLE posts ADD COLUMN body_source MEDIUMTEXT NULL AFTER body_html',
  'ALTER TABLE contact_messages ADD COLUMN note VARCHAR(1000) NULL, ADD COLUMN handled_by BIGINT UNSIGNED NULL, ADD COLUMN handled_at DATETIME(3) NULL',
  `CREATE TABLE media_files (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, url VARCHAR(255) NOT NULL UNIQUE, title VARCHAR(160) NOT NULL, credit VARCHAR(200) NULL, size_bytes INT UNSIGNED NOT NULL DEFAULT 0, sha256 CHAR(64) NULL UNIQUE, uploaded_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ${ENGINE}`,
];
export const down = [
  'DROP TABLE media_files', 'ALTER TABLE contact_messages DROP COLUMN note, DROP COLUMN handled_by, DROP COLUMN handled_at', 'ALTER TABLE posts DROP COLUMN body_source', 'DROP TABLE cms_page_versions',
  'ALTER TABLE cms_pages DROP COLUMN draft, DROP COLUMN draft_at, DROP COLUMN draft_by',
];
