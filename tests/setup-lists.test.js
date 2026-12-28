import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { publicId } from '../src/modules/identity/crypto.js';
import { insert, query, startApi } from './support/people.js';

/** Short lists an office keeps by itself: salary parts (HR21), class periods (S15), asset categories and room features (CA11), and what the website shows of hostel and transport. */
let api; const w = {};
const post = (path, body = {}, as) => api.call(path, { method: 'POST', body, as });
const DAY = (days) => new Date(Date.now() + 5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

before(async () => {
  api = await startApi('lst'); await api.person('admin', 'admin', 'SUPER_ADMIN'); await api.person('payroll', 'admin', 'PAYROLL_OFFICER'); await api.person('librarian', 'admin', 'LIBRARIAN');
  const [like] = await query('SELECT department_id, designation_id FROM employees LIMIT 1');
  w.employee = await insert("INSERT INTO employees (public_id, employee_no, full_name, department_id, designation_id, employment_type, is_faculty, joining_date, status) VALUES (:p, :no, 'List Test', :d, :g, 'permanent', 0, '2020-01-01', 'active')", { p: publicId(), no: `T-${api.suffix}`, d: like.department_id, g: like.designation_id });
  w.code = `T${api.suffix}`; [w.scale] = await query("SELECT id FROM pay_scales WHERE status = 'active' ORDER BY min_salary DESC LIMIT 1");
  await query("DELETE FROM asset_categories WHERE code = 'ZZT'", {}, 'RAW');
});
after(() => api.stop(['DELETE FROM employee_salary_structures WHERE employee_id = :employee', 'DELETE FROM salary_components WHERE code = :code', 'DELETE FROM employees WHERE id = :employee',
  "DELETE FROM asset_categories WHERE code = 'ZZT'", 'DELETE FROM features WHERE code = :code', "DELETE FROM teaching_periods WHERE code = 'ZT9'"], w));

describe('Lists the offices keep', () => {
  test('HR21 an extra salary part is given once, survives a new pay package, and ends on a day', async () => {
    const part = { code: w.code, name: 'Test phone allowance', componentType: 'allowance', calculation: 'percent', taxable: true, defaultAmount: 5 };
    assert.deepEqual((await post('/admin/hr/payroll/salary-components', { ...part, defaultAmount: 120 })).paths, ['defaultAmount']);
    assert.equal((await post('/admin/hr/payroll/salary-components', part, 'librarian')).status, 403);
    const { data } = await post('/admin/hr/payroll/salary-components', part, 'payroll'); assert.equal(data.code, w.code);
    assert.deepEqual((await post('/admin/hr/payroll/salary-components', part)).paths, ['code']);
    const give = { employeeId: w.employee, componentId: data.id, amount: 5, startsOn: DAY(-40) };
    assert.equal((await post('/admin/hr/payroll/salary-structures', give, 'payroll')).status, 201);
    assert.deepEqual((await post('/admin/hr/payroll/salary-structures', { ...give, startsOn: DAY(0) })).paths, ['componentId']);
    await api.good(`/admin/hr/employees/${w.employee}/pay-package`, { method: 'POST', body: { payScaleId: w.scale.id, payStage: 0, startsOn: DAY(-10) } });
    await api.good(`/admin/hr/employees/${w.employee}/pay-package`, { method: 'POST', body: { payScaleId: w.scale.id, payStage: 1, startsOn: DAY(0) } });
    let now = await api.good(`/admin/hr/employees/${w.employee}/salary-parts`); const mine = now.find((row) => row.code === w.code);
    assert.ok(mine && !mine.endsOn, 'the extra part stays'); assert.equal(now.filter((row) => row.code === 'BASIC' && !row.endsOn).length, 1);
    const basic = now.find((row) => row.code === 'BASIC' && !row.endsOn);
    assert.equal((await post(`/admin/hr/payroll/salary-structures/${basic.id}/end`, { endsOn: DAY(5) })).code, 'INVALID_STATE');
    const off = { name: part.name, taxable: true, defaultAmount: 5, status: 'inactive' };
    assert.equal((await api.call(`/admin/hr/payroll/salary-components/${data.id}`, { method: 'PUT', body: off })).code, 'INVALID_STATE');
    now = await api.good(`/admin/hr/payroll/salary-structures/${mine.id}/end`, { method: 'POST', body: { endsOn: DAY(-1) } }); assert.ok(!now.some((row) => row.code === w.code));
    assert.equal((await api.good(`/admin/hr/payroll/salary-components/${data.id}`, { method: 'PUT', body: off })).status, 'inactive');
    assert.deepEqual((await post('/admin/hr/payroll/salary-structures', { ...give, startsOn: DAY(3) })).paths, ['componentId']);
  });
  test('S15 class periods never overlap, and one in use stays', async () => {
    const periods = await api.good('/admin/academic/teaching-periods'); const last = periods.at(-1); const used = periods.find((row) => row.uses);
    assert.deepEqual((await post('/admin/academic/teaching-periods', { code: 'ZT9', startTime: String(last.startTime).slice(0, 5), endTime: '21:40' })).paths, ['startTime']);
    const list = (await post('/admin/academic/teaching-periods', { code: 'ZT9', startTime: '21:00', endTime: '21:40' })).data; assert.equal(list.at(-1).code, 'ZT9');
    if (used) assert.equal((await api.call(`/admin/academic/teaching-periods/${used.id}`, { method: 'DELETE' })).code, 'INVALID_STATE');
    assert.ok(!(await api.good(`/admin/academic/teaching-periods/${list.at(-1).id}`, { method: 'DELETE' })).some((row) => row.code === 'ZT9'));
  });
  test('CA11 a category in use stays, the code never changes, the name can', async () => {
    const root = '/admin/campus/asset-categories'; const list = await api.good(root); const used = list.find((row) => row.uses);
    assert.deepEqual((await post(root, { code: 'TOOLONG', name: 'Test things' })).paths, ['code']);
    const added = (await post(root, { code: 'zzt', name: 'Test things' })).data.find((row) => row.code === 'ZZT');
    assert.deepEqual((await post(root, { code: 'ZZT', name: 'Other things' })).paths, ['code']); assert.deepEqual((await post(root, { code: 'ZZU', name: 'Test things' })).paths, ['name']);
    const renamed = await api.good(`${root}/${added.id}`, { method: 'PUT', body: { code: 'ABC', name: 'Test tools' } }); assert.equal(renamed.find((row) => row.id === added.id).code, 'ZZT');
    assert.equal((await api.call(`${root}/${used.id}`, { method: 'DELETE' })).code, 'IN_USE');
    assert.ok(!(await api.good(`${root}/${added.id}`, { method: 'DELETE' })).some((row) => row.code === 'ZZT'));
    assert.ok((await post('/admin/campus/features', { code: w.code, name: `Test feature ${api.suffix}` })).data.some((row) => row.code === w.code));
    assert.equal((await post('/admin/campus/features', { code: 'NOPE', name: 'Not allowed' }, 'librarian')).status, 403);
  });
  test('the website shows the routes and hostel charges the offices saved, without any name of a student', async () => {
    const routes = await api.good('/public/transport/routes', { as: null }); assert.ok(routes.every((route) => route.fare > 0 && route.stops.length));
    const halls = await api.good('/public/hostels', { as: null }); assert.ok(halls.length && halls.every((hall) => hall.free >= 0 && Array.isArray(hall.charges))); assert.deepEqual(Object.keys(halls[0]).sort(), ['charges', 'code', 'free', 'gender', 'name']);
  });
});
