const base = process.env.QA_API_BASE ?? 'http://localhost:8000/api/v1';
const applicantEmail = process.env.QA_APPLICANT_EMAIL ?? 'qa.applicant.01@example.test';
const applicantPassword = process.env.QA_APPLICANT_PASSWORD ?? 'QaApplicant!2026';
const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@gmail.com';
const adminPassword = process.env.ADMIN_PASSWORD ?? 'demo123@R';
const log = [];
async function request(path, options = {}) { const response = await fetch(`${base}${path}`, options); let body; try { body = await response.json(); } catch { body = {}; } log.push({ path, method: options.method ?? 'GET', status: response.status, success: body.success, message: body.message, data: body.data && typeof body.data === 'object' ? { id: body.data.id, applicationStatus: body.data.applicationStatus, paymentStatus: body.data.paymentStatus, verificationStatus: body.data.verificationStatus, status: body.data.status } : undefined }); return { response, body }; }
async function login(path, email, password) { const { response } = await request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); const cookie = response.headers.get('set-cookie')?.split(';')[0]; if (!cookie) throw new Error(`No session cookie from ${path}`); return cookie; }
const applicantCookie = await login('/admission/login', applicantEmail, applicantPassword);
const adminCookie = await login('/admin/login', adminEmail, adminPassword);
const auth = (cookie, contentType = true) => ({ cookie, ...(contentType ? { 'content-type': 'application/json' } : {}) });
const applications = await request('/student/applications', { headers: auth(applicantCookie, false) });
const application = applications.body.data?.find((row) => row.applicationStatus === 'DRAFT');
if (!application) throw new Error('No draft online application available');
const id = application.id;
await request('/student/applications/draft', { method: 'POST', headers: auth(applicantCookie), body: JSON.stringify({ id, profile: { firstName: 'QA', lastName: 'Applicant 01', fatherName: 'Synthetic Parent', dateOfBirth: '2002-02-02', cnic: 'QA-CNIC-0001', gender: 'FEMALE', nationality: 'PAKISTANI', address: 'Synthetic QA address', city: 'Lahore', country: 'Pakistan' }, guardian: { guardianName: 'Synthetic Parent', relationship: 'Parent', phone: '03001234567' }, academics: [{ qualificationLevel: 'MATRIC', institutionName: 'Synthetic QA School', board: 'QA Board', passingYear: 2023, obtainedMarks: 900, totalMarks: 1100 }, { qualificationLevel: 'INTERMEDIATE', institutionName: 'Synthetic QA College', board: 'QA Board', passingYear: 2025, obtainedMarks: 850, totalMarks: 1100 }] }) });
async function upload(type) { const form = new FormData(); form.set('documentType', type); form.set('file', new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }), `${type.toLowerCase()}.png`); await request(`/student/applications/${id}/documents`, { method: 'POST', headers: { cookie: applicantCookie }, body: form }); }
await upload('PHOTOGRAPH'); await upload('SIGNATURE'); await upload('IDENTITY');
await request(`/student/applications/${id}/submit`, { method: 'POST', headers: auth(applicantCookie), body: '{}' });
await request(`/student/applications/${id}/simulated-card-payment`, { method: 'POST', headers: auth(applicantCookie), body: JSON.stringify({ cardNumber: '4242424242424242', expiry: '12/34', cvv: '123', cardholder: 'QA Applicant 01' }) });
const docs = await request(`/admin/admissions/applications/${id}`, { headers: auth(adminCookie, false) });
for (const document of docs.body.data?.documents ?? []) if (document.verificationStatus === 'PENDING') await request(`/admin/admissions/documents/${document.id}/verify`, { method: 'POST', headers: auth(adminCookie), body: JSON.stringify({ remarks: 'QA verifier accepted synthetic document' }) });
await request(`/admin/admissions/applications/${id}/under_review`, { method: 'POST', headers: auth(adminCookie), body: JSON.stringify({}) });
await request(`/admin/admissions/applications/${id}/verified`, { method: 'POST', headers: auth(adminCookie), body: JSON.stringify({}) });
await request(`/admin/admissions/applications/${id}/eligible`, { method: 'POST', headers: auth(adminCookie), body: JSON.stringify({}) });
await request(`/admin/admissions/applications/${id}/decision`, { method: 'POST', headers: auth(adminCookie), body: JSON.stringify({ decision: 'APPROVED', remarks: 'QA direct-admission approval after verification' }) });
const offer = await request(`/admin/admissions/applications/${id}/offers`, { method: 'POST', headers: auth(adminCookie), body: JSON.stringify({ expiresAt: '2027-12-31T23:59:59.000Z' }) });
const offers = await request('/student/offers', { headers: auth(applicantCookie, false) });
const offerId = offer.body.data?.id ?? offers.body.data?.[0]?.id;
if (offerId) { await request(`/student/offers/${offerId}/respond`, { method: 'POST', headers: auth(applicantCookie), body: JSON.stringify({ action: 'ACCEPT' }) }); const enrollment = await request(`/student/offers/${offerId}/enrollment`, { method: 'POST', headers: auth(applicantCookie), body: '{}' }); const enrollmentId = enrollment.body.data?.id; if (enrollmentId) await request(`/admin/admissions/enrollments/${enrollmentId}/approve`, { method: 'POST', headers: auth(adminCookie), body: '{}' }); }
console.log(JSON.stringify({ applicationId: id, log }, null, 2));
