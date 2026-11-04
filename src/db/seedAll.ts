import { seedAdmissionData } from './seedAdmission.js';
import { seedPublicData } from './seedPublic.js';
import { finishDemoSeed, prepareDemoSeed } from './seedSafety.js';

await prepareDemoSeed();
try {
  const publicData = await seedPublicData();
  const admissionData = await seedAdmissionData();
  console.log(JSON.stringify({ publicData, admissionData }));
} finally {
  await finishDemoSeed();
}
