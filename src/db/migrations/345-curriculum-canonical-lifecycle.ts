import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;
  await sequelize.query("UPDATE curriculum_versions SET status = 'PUBLISHED' WHERE status = 'ACTIVE'", { type: QueryTypes.UPDATE });
  await sequelize.query("UPDATE curriculum_versions SET status = 'SUPERSEDED' WHERE status = 'RETIRED'", { type: QueryTypes.UPDATE });
  await queryInterface.changeColumn('curriculum_versions', 'status', {
    type: DataTypes.ENUM('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'PUBLISHED', 'SUPERSEDED', 'ARCHIVED'),
    allowNull: false,
    defaultValue: 'DRAFT',
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  // Lossy rollback: PUBLISHED becomes ACTIVE and both SUPERSEDED/ARCHIVED become RETIRED,
  // so historical publication/supersession distinctions cannot be reconstructed.
  const sequelize = queryInterface.sequelize;
  await queryInterface.changeColumn('curriculum_versions', 'status', {
    type: DataTypes.ENUM('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'ACTIVE', 'RETIRED', 'REJECTED', 'PUBLISHED', 'SUPERSEDED', 'ARCHIVED'),
    allowNull: false,
    defaultValue: 'DRAFT',
  });
  await sequelize.query("UPDATE curriculum_versions SET status = 'ACTIVE' WHERE status = 'PUBLISHED'", { type: QueryTypes.UPDATE });
  await sequelize.query("UPDATE curriculum_versions SET status = 'RETIRED' WHERE status IN ('SUPERSEDED','ARCHIVED')", { type: QueryTypes.UPDATE });
}
