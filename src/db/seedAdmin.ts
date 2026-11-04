import { initializeAdmin } from '../controllers/authController.js';
import { config } from '../config/env.js';
import { connectDatabase, disconnectDatabase } from './connection.js';
import '../models/index.js';

try {
  await connectDatabase();
  await initializeAdmin(config.admin.name, config.admin.email, config.admin.password);
  console.log('Initial administrator is present. Existing credentials were not changed.');
} catch (error) {
  console.error('Could not create or verify the initial administrator.', error);
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
