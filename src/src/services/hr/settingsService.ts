import type { Transaction } from 'sequelize';
import { HrSettings } from '../../models/hr/foundation.js';
import type { Row } from '../../models/hr/define.js';

export async function loadSettings(transaction?: Transaction): Promise<Row> {
  const row = await HrSettings.findByPk(1, { transaction });
  if (row) return row;
  return HrSettings.create({ id: 1 }, { transaction });
}
