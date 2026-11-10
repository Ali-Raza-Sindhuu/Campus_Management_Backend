import { DataTypes, type ModelAttributeColumnOptions, type QueryInterface } from 'sequelize';

/** Compact column builders shared by the admission/finance migrations. */
export const UINT = DataTypes.INTEGER.UNSIGNED;
export const idColumn = { type: UINT, autoIncrement: true, primaryKey: true } as const;
export const timestamps = { created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false } } as const;
export const createdOnly = { created_at: { type: DataTypes.DATE, allowNull: false } } as const;
export const fk = (table: string, allowNull = false, onDelete: 'RESTRICT' | 'SET NULL' | 'CASCADE' = 'RESTRICT'): ModelAttributeColumnOptions => ({ type: UINT, allowNull, references: { model: table, key: 'id' }, onDelete, onUpdate: 'CASCADE' });
export const actor = (): ModelAttributeColumnOptions => fk('users', true, 'SET NULL');
export const money = (allowNull = false, defaultValue?: number): ModelAttributeColumnOptions => ({ type: DataTypes.DECIMAL(14, 2), allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) });
export const percent = (allowNull = true, defaultValue?: number): ModelAttributeColumnOptions => ({ type: DataTypes.DECIMAL(5, 2), allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) });
export const str = (length: number, allowNull = true, defaultValue?: string): ModelAttributeColumnOptions => ({ type: DataTypes.STRING(length), allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) });
export const enumOf = (values: readonly string[], allowNull = false, defaultValue?: string): ModelAttributeColumnOptions => ({ type: DataTypes.ENUM(...values), allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) });
export const bool = (defaultValue = false): ModelAttributeColumnOptions => ({ type: DataTypes.BOOLEAN, allowNull: false, defaultValue });
export const uint = (allowNull = true, defaultValue?: number): ModelAttributeColumnOptions => ({ type: UINT, allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) });
export const date = (allowNull = true): ModelAttributeColumnOptions => ({ type: DataTypes.DATEONLY, allowNull });
export const dateTime = (allowNull = true): ModelAttributeColumnOptions => ({ type: DataTypes.DATE, allowNull });
export const text = (allowNull = true): ModelAttributeColumnOptions => ({ type: DataTypes.TEXT, allowNull });
export const json = (allowNull = true): ModelAttributeColumnOptions => ({ type: DataTypes.JSON, allowNull });
export const currency = (defaultValue = 'PKR'): ModelAttributeColumnOptions => ({ type: DataTypes.CHAR(3), allowNull: false, defaultValue });

export interface IndexSpec { fields: string[]; name: string; unique?: boolean }

export async function createTable(queryInterface: QueryInterface, name: string, attributes: Record<string, ModelAttributeColumnOptions>, indexes: IndexSpec[] = []): Promise<void> {
  if (await queryInterface.tableExists(name)) return;
  await queryInterface.createTable(name, attributes);
  for (const index of indexes) await queryInterface.addIndex(name, index.fields, { name: index.name, unique: index.unique ?? false });
}
export async function dropTables(queryInterface: QueryInterface, names: string[]): Promise<void> {
  for (const name of names) if (await queryInterface.tableExists(name)) await queryInterface.dropTable(name);
}
export async function addColumns(queryInterface: QueryInterface, table: string, columns: Record<string, ModelAttributeColumnOptions>): Promise<void> {
  const description = await queryInterface.describeTable(table);
  for (const [name, definition] of Object.entries(columns)) if (!description[name]) await queryInterface.addColumn(table, name, definition);
}
export async function dropColumns(queryInterface: QueryInterface, table: string, names: string[]): Promise<void> {
  const description = await queryInterface.describeTable(table);
  const foreignKeys = await queryInterface.getForeignKeyReferencesForTable(table) as unknown as Array<{ constraintName: string; columnName: string }>;
  for (const name of names) {
    if (!description[name]) continue;
    for (const key of foreignKeys.filter((item) => item.columnName === name && item.constraintName !== 'PRIMARY')) await queryInterface.removeConstraint(table, key.constraintName).catch(() => undefined);
    await queryInterface.removeColumn(table, name);
  }
}
