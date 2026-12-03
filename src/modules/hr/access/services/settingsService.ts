import type { Transaction } from 'sequelize';
import { HrSettings } from '../../people/models/foundation.js';
import type { Row } from '../../people/models/define.js';

export async function loadSettings(transaction?: Transaction): Promise<Row> {
  const row = await HrSettings.findByPk(1, { transaction });
  if (row) return row;
  return HrSettings.create({ id: 1 }, { transaction });
}
