import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(query: QueryInterface): Promise<void> {
  if (await query.tableExists('admission_activation_tokens')) return;
  await query.createTable('admission_activation_tokens', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    application_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_applications', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    admission_account_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_accounts', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    token_hash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    expires_at: { type: DataTypes.DATE, allowNull: false },
    used_at: { type: DataTypes.DATE, allowNull: true },
    created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.addIndex('admission_activation_tokens', ['application_id', 'expires_at'], { name: 'idx_activation_application_expiry' });
}

export async function down(query: QueryInterface): Promise<void> {
  if (await query.tableExists('admission_activation_tokens')) await query.dropTable('admission_activation_tokens');
}
