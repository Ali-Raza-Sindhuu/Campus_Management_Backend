import { table } from '../sql.js';

/** M12 Library (catalogue part) — docs/02-DATA_MODEL.md */
export const up = [
  table('library_items', `item_type VARCHAR(20) NOT NULL,
    isbn VARCHAR(20) NULL,
    title VARCHAR(300) NOT NULL,
    authors VARCHAR(300) NOT NULL,
    publisher VARCHAR(190) NULL,
    edition VARCHAR(40) NULL,
    year SMALLINT UNSIGNED NULL,
    subjects VARCHAR(300) NULL,
    call_number VARCHAR(60) NULL,
    language VARCHAR(40) NOT NULL DEFAULT 'English',
    is_public TINYINT(1) NOT NULL DEFAULT 1,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    FULLTEXT KEY ft_library_items (title, authors, subjects)`),
  table('library_copies', `item_id BIGINT UNSIGNED NOT NULL,
    accession_no VARCHAR(30) NOT NULL UNIQUE,
    barcode VARCHAR(40) NOT NULL UNIQUE,
    location_room_id BIGINT UNSIGNED NULL,
    shelf VARCHAR(40) NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'available',
    INDEX idx_copies_item (item_id, status),
    CONSTRAINT fk_copies_item FOREIGN KEY (item_id) REFERENCES library_items(id) ON DELETE CASCADE,
    CONSTRAINT fk_copies_room FOREIGN KEY (location_room_id) REFERENCES rooms(id)`),
];
