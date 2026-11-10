const base = process.env.QA_API_BASE ?? 'http://localhost:8000/api/v1';
const email = process.env.QA_APPLICANT_EMAIL ?? 'qa.applicant.01@example.test';
const password = process.env.QA_APPLICANT_PASSWORD ?? 'QaApplicant!2026';

const login = await fetch(`${base}/admission/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
const loginBody = await login.json();
if (!login.ok) throw new Error(`login ${login.status}: ${JSON.stringify(loginBody)}`);
const cookie = login.headers.get('set-cookie')?.split(';')[0];
if (!cookie) throw new Error('Admission login did not return a session cookie');
const applicationsResponse = await fetch(`${base}/student/applications`, { headers: { cookie } });
const applicationsBody = await applicationsResponse.json();
const application = applicationsBody.data?.find((item) => item.applicationStatus === 'DRAFT');
if (!application) throw new Error(`No draft application available: ${JSON.stringify(applicationsBody)}`);

const valid = new FormData();
valid.set('documentType', 'ADDITIONAL');
valid.set('file', new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }), 'qa-valid.png');
const validResponse = await fetch(`${base}/student/applications/${application.id}/documents`, { method: 'POST', headers: { cookie }, body: valid });
const validBody = await validResponse.json();
console.log(JSON.stringify({ applicationId: application.id, validUpload: { status: validResponse.status, body: validBody } }, null, 2));

const invalid = new FormData();
invalid.set('documentType', 'ADDITIONAL');
invalid.set('file', new Blob(['not an image'], { type: 'text/plain' }), 'qa-invalid.txt');
const invalidResponse = await fetch(`${base}/student/applications/${application.id}/documents`, { method: 'POST', headers: { cookie }, body: invalid });
const invalidBody = await invalidResponse.json();
console.log(JSON.stringify({ invalidUpload: { status: invalidResponse.status, body: invalidBody } }, null, 2));

if (validResponse.status !== 201 || invalidResponse.status !== 400) process.exitCode = 1;
