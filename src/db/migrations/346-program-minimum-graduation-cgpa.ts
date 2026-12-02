import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const description = await queryInterface.describeTable('programs');
  if (!description.min_graduation_cgpa) {
    await queryInterface.addColumn('programs', 'min_graduation_cgpa', {
      type: DataTypes.DECIMAL(3, 2),
      allowNull: true,
    });
  }

  await queryInterface.sequelize.query(
    `UPDATE programs p
      LEFT JOIN degree_levels dl ON dl.id = p.degree_level_id
      SET p.min_graduation_cgpa = dl.min_graduation_cgpa
      WHERE p.min_graduation_cgpa IS NULL`,
    { type: QueryTypes.UPDATE },
  );

  const departmentColumns = await queryInterface.describeTable('departments');
  if (departmentColumns.academic_unit_id) {
    const unassignedDepartments = await queryInterface.sequelize.query<{ id: number }>(
      'SELECT id FROM departments WHERE academic_unit_id IS NULL ORDER BY id',
      { type: QueryTypes.SELECT },
    );
    if (unassignedDepartments.length === 0) {
      await queryInterface.changeColumn('departments', 'academic_unit_id', {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        references: { model: 'academic_units', key: 'id' },
        onDelete: 'RESTRICT',
        onUpdate: 'CASCADE',
      });
    } else {
      console.warn(
        `Migration 346: department faculty assignments could not be inferred; ` +
        `academic_unit_id remains nullable for department IDs: ${unassignedDepartments.map(({ id }) => id).join(', ')}`,
      );
    }
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const departmentColumns = await queryInterface.describeTable('departments');
  if (departmentColumns.academic_unit_id) {
    await queryInterface.changeColumn('departments', 'academic_unit_id', {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      references: { model: 'academic_units', key: 'id' },
      onDelete: 'RESTRICT',
      onUpdate: 'CASCADE',
    });
  }

  const programColumns = await queryInterface.describeTable('programs');
  if (programColumns.min_graduation_cgpa) {
    // Lossy rollback: per-program minimum CGPA snapshots and overrides cannot be reconstructed.
    await queryInterface.removeColumn('programs', 'min_graduation_cgpa');
  }
}
