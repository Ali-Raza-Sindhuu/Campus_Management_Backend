import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('program_learning_outcomes'))) {
    await queryInterface.createTable('program_learning_outcomes', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      program_id: {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        references: { model: 'programs', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      code: { type: DataTypes.STRING(40), allowNull: false },
      title: { type: DataTypes.STRING(180), allowNull: false },
      description: { type: DataTypes.TEXT, allowNull: true },
      status: { type: DataTypes.ENUM('ACTIVE', 'ARCHIVED'), allowNull: false, defaultValue: 'ACTIVE' },
      version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  const ploIndexes = await queryInterface.showIndex('program_learning_outcomes');
  if (!Array.isArray(ploIndexes) || !ploIndexes.some((index) => index.name === 'uq_program_learning_outcomes_code')) {
    await queryInterface.addIndex('program_learning_outcomes', ['program_id', 'code'], {
      name: 'uq_program_learning_outcomes_code',
      unique: true,
    });
  }

  if (!(await queryInterface.tableExists('clo_plo_mappings'))) {
    await queryInterface.createTable('clo_plo_mappings', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      clo_id: {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        references: { model: 'course_learning_outcomes', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      plo_id: {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        references: { model: 'program_learning_outcomes', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      level: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  const mappingIndexes = await queryInterface.showIndex('clo_plo_mappings');
  if (!Array.isArray(mappingIndexes) || !mappingIndexes.some((index) => index.name === 'uq_clo_plo_mapping_pair')) {
    await queryInterface.addIndex('clo_plo_mappings', ['clo_id', 'plo_id'], {
      name: 'uq_clo_plo_mapping_pair',
      unique: true,
    });
  }
  if (!Array.isArray(mappingIndexes) || !mappingIndexes.some((index) => index.name === 'idx_clo_plo_mapping_plo')) {
    await queryInterface.addIndex('clo_plo_mappings', ['plo_id'], {
      name: 'idx_clo_plo_mapping_plo',
    });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  // Lossy rollback: dropping these tables permanently removes PLOs and CLO/PLO mappings.
  if (await queryInterface.tableExists('clo_plo_mappings')) {
    await queryInterface.dropTable('clo_plo_mappings');
  }
  if (await queryInterface.tableExists('program_learning_outcomes')) {
    await queryInterface.dropTable('program_learning_outcomes');
  }
}
