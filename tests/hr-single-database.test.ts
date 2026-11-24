import { describe, expect, it } from 'vitest';
import { config } from '../src/config/env.js';
import { sequelize } from '../src/db/connection.js';
import { getHrDatabaseName, hrSequelize } from '../src/db/hrConnection.js';

describe('shared CMS database connection', () => {
  it('uses the CMS Sequelize instance and configured database for HRMS', () => {
    expect(hrSequelize).toBe(sequelize);
    expect(getHrDatabaseName()).toBe(config.database.name);
  });
});
