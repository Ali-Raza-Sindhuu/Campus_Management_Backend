import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { down, up } from '../../../../db/migrations/346-program-minimum-graduation-cgpa.js';

function migrationDatabase(
  departmentRows: Array<{ id: number }>,
  programHasColumn = false,
  programs = [{ id: 1, degreeLevelMinimum: 2.25, minGraduationCgpa: null as number | null }],
) {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const queryInterface = {
    describeTable: async (table: string) => {
      calls.push({ name: 'describeTable', args: [table] });
      if (table === 'programs') return programHasColumn
        ? { degree_level_id: {}, min_graduation_cgpa: {} }
        : { degree_level_id: {} };
      return { academic_unit_id: {} };
    },
    addColumn: async (...args: unknown[]) => { calls.push({ name: 'addColumn', args }); },
    changeColumn: async (...args: unknown[]) => { calls.push({ name: 'changeColumn', args }); },
    removeColumn: async (...args: unknown[]) => { calls.push({ name: 'removeColumn', args }); },
    sequelize: {
      query: async (sql: string) => {
        calls.push({ name: 'query', args: [sql] });
        if (sql.startsWith('SELECT id FROM departments')) return departmentRows;
        if (sql.includes('UPDATE programs p')) {
          for (const program of programs) {
            if (program.minGraduationCgpa == null) program.minGraduationCgpa = program.degreeLevelMinimum;
          }
        }
        return [];
      },
    },
  };
  return { queryInterface, calls };
}

test('migration backfills program snapshots and tightens department faculty only with no null rows', async () => {
  const programs = [{ id: 1, degreeLevelMinimum: 2.25, minGraduationCgpa: null as number | null }];
  const { queryInterface, calls } = migrationDatabase([], false, programs);
  await up(queryInterface as never);

  assert.ok(calls.some(({ name, args }) => name === 'addColumn' && args[0] === 'programs' && args[1] === 'min_graduation_cgpa'));
  assert.ok(calls.some(({ name, args }) => name === 'query' && String(args[0]).includes('SET p.min_graduation_cgpa = dl.min_graduation_cgpa')));
  assert.equal(programs[0].minGraduationCgpa, 2.25);
  const departmentChange = calls.find(({ name, args }) => name === 'changeColumn' && args[0] === 'departments');
  assert.equal((departmentChange?.args[2] as { allowNull: boolean }).allowNull, false);
});

test('migration reports unassigned department IDs and leaves that column nullable', async (context: TestContext) => {
  const { queryInterface, calls } = migrationDatabase([{ id: 4 }, { id: 9 }]);
  let warning = '';
  context.mock.method(console, 'warn', (message: string) => { warning = message; });
  await up(queryInterface as never);

  assert.match(warning, /department IDs: 4, 9/);
  assert.equal(calls.some(({ name, args }) => name === 'changeColumn' && args[0] === 'departments'), false);
});

test('migration rollback restores nullable department links and drops the program snapshot column', async () => {
  const { queryInterface, calls } = migrationDatabase([], true);
  await down(queryInterface as never);

  const departmentChange = calls.find(({ name, args }) => name === 'changeColumn' && args[0] === 'departments');
  assert.equal((departmentChange?.args[2] as { allowNull: boolean }).allowNull, true);
  assert.ok(calls.some(({ name, args }) => name === 'removeColumn' && args[0] === 'programs' && args[1] === 'min_graduation_cgpa'));
});

