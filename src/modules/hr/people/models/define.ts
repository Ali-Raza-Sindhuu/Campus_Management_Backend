import { DataTypes, Model, type ModelAttributes, type ModelStatic } from 'sequelize';
import { hrSequelize } from '../../../../db/hrConnection.js';
import { parseJsonAttribute } from '../../../../db/jsonAttribute.js';

/** Loosely typed models for the HR module; business rules live in the pure engines under services/hr. Sequelize is configured with underscored: true. */
export type Row = Model & Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type RowModel = ModelStatic<Row>;

export const A = {
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  uint: (allowNull = true, defaultValue?: number) => ({ type: DataTypes.INTEGER.UNSIGNED, allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) }),
  str: (length: number, allowNull = true, defaultValue?: string) => ({ type: DataTypes.STRING(length), allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) }),
  char: (length: number, allowNull = true) => ({ type: DataTypes.CHAR(length), allowNull }),
  text: (allowNull = true) => ({ type: DataTypes.TEXT, allowNull }),
  longText: (allowNull = true) => ({ type: DataTypes.TEXT('long'), allowNull }),
  bool: (defaultValue = false) => ({ type: DataTypes.BOOLEAN, allowNull: false, defaultValue }),
  date: (allowNull = true) => ({ type: DataTypes.DATEONLY, allowNull }),
  dt: (allowNull = true) => ({ type: DataTypes.DATE, allowNull }),
  en: (values: readonly string[], allowNull = false, defaultValue?: string) => ({ type: DataTypes.ENUM(...values), allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) }),
  cur: (defaultValue = 'PKR') => ({ type: DataTypes.CHAR(3), allowNull: false, defaultValue }),
  dec: (name: string, precision: number, scale: number, allowNull = true, defaultValue?: number) => ({
    type: DataTypes.DECIMAL(precision, scale), allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}),
    get(this: Model) { const value = this.getDataValue(name) as unknown; return value == null ? null : Number(value); },
  }),
  json: (name: string, allowNull = true) => ({ type: DataTypes.JSON, allowNull, get(this: Model) { return parseJsonAttribute(this.getDataValue(name)); } }),
};
export const money = (name: string, allowNull = true, defaultValue?: number) => A.dec(name, 14, 2, allowNull, defaultValue);
export const pct = (name: string, allowNull = true, defaultValue?: number) => A.dec(name, 5, 2, allowNull, defaultValue);

export function define(name: string, tableName: string, attributes: ModelAttributes, options: { timestamps?: boolean; updatedAt?: boolean } = {}): RowModel {
  const model = class extends Model {} as unknown as RowModel;
  Object.defineProperty(model, 'name', { value: name });
  model.init(attributes, {
    sequelize: hrSequelize,
    tableName,
    ...(options.timestamps === false ? { timestamps: false } : {}),
    ...(options.updatedAt === false ? { updatedAt: false } : {}),
  });
  return model;
}
