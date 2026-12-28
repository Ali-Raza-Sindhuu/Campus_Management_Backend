import { table } from '../sql.js';

/** Purchase orders (docs/13 §10.0 F27) and cost centres on bills (F28). `cost_centers` itself exists since 0035. */
export const up = [
  table('purchase_orders', `order_no VARCHAR(20) NOT NULL UNIQUE, vendor_id BIGINT UNSIGNED NOT NULL, cost_center_id BIGINT UNSIGNED NULL, order_date DATE NOT NULL, needed_by DATE NULL, description VARCHAR(500) NOT NULL,
    subtotal DECIMAL(14,2) NOT NULL, tax DECIMAL(14,2) NOT NULL DEFAULT 0, total DECIMAL(14,2) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'draft', version INT UNSIGNED NOT NULL DEFAULT 1,
    created_by BIGINT UNSIGNED NOT NULL, approved_by BIGINT UNSIGNED NULL, approved_at DATETIME(3) NULL, KEY idx_order_status (status, order_date),
    CONSTRAINT fk_order_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (id), CONSTRAINT fk_order_center FOREIGN KEY (cost_center_id) REFERENCES cost_centers (id),
    CONSTRAINT fk_order_creator FOREIGN KEY (created_by) REFERENCES users (id), CONSTRAINT fk_order_approver FOREIGN KEY (approved_by) REFERENCES users (id)`),
  table('purchase_order_lines', `order_id BIGINT UNSIGNED NOT NULL, description VARCHAR(240) NOT NULL, quantity DECIMAL(10,2) NOT NULL, unit_price DECIMAL(14,2) NOT NULL, amount DECIMAL(14,2) NOT NULL,
    expense_account_id BIGINT UNSIGNED NULL, received_qty DECIMAL(10,2) NOT NULL DEFAULT 0,
    KEY idx_order_line (order_id), CONSTRAINT fk_order_line_order FOREIGN KEY (order_id) REFERENCES purchase_orders (id) ON DELETE CASCADE,
    CONSTRAINT fk_order_line_account FOREIGN KEY (expense_account_id) REFERENCES chart_of_accounts (id)`),
  'ALTER TABLE bills ADD COLUMN purchase_order_id BIGINT UNSIGNED NULL AFTER vendor_id, ADD COLUMN cost_center_id BIGINT UNSIGNED NULL AFTER purchase_order_id, ADD CONSTRAINT fk_bill_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders (id), ADD CONSTRAINT fk_bill_center FOREIGN KEY (cost_center_id) REFERENCES cost_centers (id)',
];
export const down = ['ALTER TABLE bills DROP FOREIGN KEY fk_bill_order, DROP FOREIGN KEY fk_bill_center, DROP COLUMN purchase_order_id, DROP COLUMN cost_center_id', 'DROP TABLE IF EXISTS purchase_order_lines', 'DROP TABLE IF EXISTS purchase_orders'];
