import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(query: QueryInterface): Promise<void> {
  if (await query.tableExists('notifications')) return;
  await query.createTable('notifications', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    event_key: { type: DataTypes.STRING(160), allowNull: false, unique: true },
    event_type: { type: DataTypes.STRING(60), allowNull: false }, title: { type: DataTypes.STRING(180), allowNull: false },
    message: { type: DataTypes.TEXT, allowNull: false }, read_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.addIndex('notifications', ['user_id', 'created_at'], { name: 'idx_notifications_user_created' });
}
