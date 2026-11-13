import type { QueryInterface } from 'sequelize';
import { DataTypes } from 'sequelize';

/** Aligns the persisted admission workflow with rolling first-come/direct admission. */
export async function up(queryInterface: QueryInterface): Promise<void> {
  const applicationTable = await queryInterface.describeTable('admission_applications');
  if (applicationTable.application_status) {
    await queryInterface.changeColumn('admission_applications', 'application_status', {
      type: DataTypes.ENUM('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CORRECTION', 'VERIFIED', 'ELIGIBLE', 'INELIGIBLE', 'SELECTED', 'OFFERED', 'ACCEPTED', 'REJECTED', 'WAITLISTED', 'CAPACITY_FULL', 'DEFERRED', 'WITHDRAWN', 'ENROLLED'),
      allowNull: false,
      defaultValue: 'DRAFT',
    });
  }

  const offeringTable = await queryInterface.describeTable('program_admission_sessions');
  if (offeringTable.waitlist_enabled) {
    await queryInterface.changeColumn('program_admission_sessions', 'waitlist_enabled', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
  }
  if (offeringTable.auto_promote_waitlist) {
    await queryInterface.changeColumn('program_admission_sessions', 'auto_promote_waitlist', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
  }
  await queryInterface.sequelize.query('UPDATE program_admission_sessions SET waitlist_enabled = 0, auto_promote_waitlist = 0');
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const offeringTable = await queryInterface.describeTable('program_admission_sessions');
  if (offeringTable.waitlist_enabled) {
    await queryInterface.changeColumn('program_admission_sessions', 'waitlist_enabled', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true });
  }
  if (offeringTable.auto_promote_waitlist) {
    await queryInterface.changeColumn('program_admission_sessions', 'auto_promote_waitlist', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true });
  }
}
