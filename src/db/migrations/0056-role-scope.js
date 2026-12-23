/**
 * Role scope — docs/13 §14.0 rules RS1–RS2. Head of Department and Dean roles given without a scope take it from the HR appointment
 * (one row per department or faculty). Roles without an appointment keep `global`, which opens nothing for these two roles.
 */
const give = (role, scope, source) => [
  `INSERT IGNORE INTO user_roles (user_id, role_id, scope_type, scope_id, valid_from, valid_to)
    SELECT ur.user_id, ur.role_id, '${scope}', x.id, ur.valid_from, ur.valid_to FROM user_roles ur JOIN roles r ON r.id = ur.role_id AND r.code = '${role}'
    JOIN employees e ON e.user_id = ur.user_id JOIN ${source} = e.id AND x.deleted_at IS NULL WHERE ur.scope_type = 'global'`,
  `DELETE ur FROM user_roles ur JOIN roles r ON r.id = ur.role_id AND r.code = '${role}'
    JOIN user_roles s ON s.user_id = ur.user_id AND s.role_id = ur.role_id AND s.scope_type = '${scope}' WHERE ur.scope_type = 'global'`,
];
export const up = [...give('HOD', 'department', 'departments x ON x.hod_employee_id'), ...give('DEAN', 'faculty', 'faculties x ON x.dean_employee_id')];
export const down = ["UPDATE IGNORE user_roles SET scope_type = 'global', scope_id = 0 WHERE scope_type IN ('department', 'faculty')"];
