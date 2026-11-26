import { DataTypes, type QueryInterface } from 'sequelize';
export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.createTable('content_posts', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    type: { type: DataTypes.ENUM('news', 'event', 'faq'), allowNull: false },
    title: { type: DataTypes.STRING(255), allowNull: false }, slug: { type: DataTypes.STRING(255), allowNull: false, unique: true },
    summary: { type: DataTypes.TEXT, allowNull: true }, body: { type: DataTypes.TEXT('long'), allowNull: false }, category: { type: DataTypes.STRING(100), allowNull: true },
    event_date: { type: DataTypes.DATE, allowNull: true }, location: { type: DataTypes.STRING(255), allowNull: true },
    status: { type: DataTypes.ENUM('draft', 'published', 'archived'), allowNull: false, defaultValue: 'draft' }, published_at: { type: DataTypes.DATE, allowNull: true },
    created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true }, version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
    created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }, updated_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  });
  await queryInterface.addIndex('content_posts', ['type', 'status', 'published_at'], { name: 'idx_content_publication' });
}
