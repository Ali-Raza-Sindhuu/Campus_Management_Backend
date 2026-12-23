/**
 * Campus & Facilities v3.6 — docs/13 §3.0 rules CA1–CA10.
 * Maintenance requests and the asset register (docs/02 M02). Buildings, floors, rooms, features and bookings exist since P1a.
 */
const STAMPS = 'created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)';
const ENGINE = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

export const up = [
  `CREATE TABLE asset_categories (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, code VARCHAR(10) NOT NULL UNIQUE, name VARCHAR(80) NOT NULL, ${STAMPS}) ${ENGINE}`,
  "INSERT INTO asset_categories (code, name) VALUES ('FRN','Furniture'),('ITE','Computers & IT'),('LAB','Laboratory equipment'),('ELE','Electrical & cooling'),('AVE','Audio & video'),('SPT','Sports equipment'),('OTH','Other')",
  `CREATE TABLE assets (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, asset_tag VARCHAR(30) NOT NULL UNIQUE, category_id BIGINT UNSIGNED NOT NULL, name VARCHAR(160) NOT NULL, make_model VARCHAR(160) NULL, serial_no VARCHAR(80) NULL,
    room_id BIGINT UNSIGNED NULL, custodian_employee_id BIGINT UNSIGNED NULL, purchase_date DATE NULL, purchase_cost DECIMAL(12,2) NULL, warranty_until DATE NULL,
    status ENUM('in_use','in_store','under_repair','disposed') NOT NULL DEFAULT 'in_use', notes VARCHAR(500) NULL, version INT UNSIGNED NOT NULL DEFAULT 1, ${STAMPS},
    KEY ix_assets_room (room_id, status), CONSTRAINT fk_assets_category FOREIGN KEY (category_id) REFERENCES asset_categories(id), CONSTRAINT fk_assets_room FOREIGN KEY (room_id) REFERENCES rooms(id),
    CONSTRAINT fk_assets_custodian FOREIGN KEY (custodian_employee_id) REFERENCES employees(id)) ${ENGINE}`,
  `CREATE TABLE asset_movements (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, asset_id BIGINT UNSIGNED NOT NULL, from_room_id BIGINT UNSIGNED NULL, to_room_id BIGINT UNSIGNED NULL, status_after VARCHAR(20) NOT NULL, reason VARCHAR(300) NULL,
    moved_by BIGINT UNSIGNED NOT NULL, moved_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY ix_asset_movements (asset_id, id), CONSTRAINT fk_asset_movements_asset FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE CASCADE, CONSTRAINT fk_asset_movements_from FOREIGN KEY (from_room_id) REFERENCES rooms(id),
    CONSTRAINT fk_asset_movements_to FOREIGN KEY (to_room_id) REFERENCES rooms(id), CONSTRAINT fk_asset_movements_user FOREIGN KEY (moved_by) REFERENCES users(id)) ${ENGINE}`,
  `CREATE TABLE maintenance_requests (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, ticket_no VARCHAR(20) NOT NULL UNIQUE, building_id BIGINT UNSIGNED NOT NULL, room_id BIGINT UNSIGNED NULL, asset_id BIGINT UNSIGNED NULL,
    category ENUM('electrical','plumbing','it','furniture','civil','hvac','cleaning','other') NOT NULL, priority ENUM('low','medium','high','urgent') NOT NULL DEFAULT 'medium', title VARCHAR(160) NOT NULL, description VARCHAR(2000) NULL,
    status ENUM('open','in_progress','on_hold','resolved') NOT NULL DEFAULT 'open', blocks_room TINYINT(1) NOT NULL DEFAULT 0, assigned_employee_id BIGINT UNSIGNED NULL, resolution VARCHAR(1000) NULL,
    reported_by BIGINT UNSIGNED NOT NULL, resolved_at DATETIME(3) NULL, version INT UNSIGNED NOT NULL DEFAULT 1, ${STAMPS},
    KEY ix_maintenance_status (status, priority), KEY ix_maintenance_room (room_id, status), CONSTRAINT fk_maintenance_building FOREIGN KEY (building_id) REFERENCES buildings(id), CONSTRAINT fk_maintenance_room FOREIGN KEY (room_id) REFERENCES rooms(id),
    CONSTRAINT fk_maintenance_asset FOREIGN KEY (asset_id) REFERENCES assets(id), CONSTRAINT fk_maintenance_employee FOREIGN KEY (assigned_employee_id) REFERENCES employees(id), CONSTRAINT fk_maintenance_user FOREIGN KEY (reported_by) REFERENCES users(id)) ${ENGINE}`,
];
export const down = ['DROP TABLE maintenance_requests', 'DROP TABLE asset_movements', 'DROP TABLE assets', 'DROP TABLE asset_categories'];
