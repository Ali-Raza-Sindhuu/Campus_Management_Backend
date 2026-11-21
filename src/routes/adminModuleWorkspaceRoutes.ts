import { Router, type NextFunction, type Request, type Response } from 'express';
import { Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../db/connection.js';
import { AdminModuleWorkspace, type AdminWorkspaceKey } from '../models/adminModuleWorkspace.js';
import { requireAuth, requireRoles } from '../middlewares/auth.js';

const router = Router();
function requireWorkspaceRole(request: Request, response: Response, next: NextFunction): void {
  const roleCheck = request.params.workspace === 'academic'
    ? requireRoles('SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER', 'FACULTY_DEAN', 'DEPARTMENT_HEAD')
    : requireRoles('SUPER_ADMIN', 'ADMIN');
  roleCheck(request, response, next);
}
const keys = {
  academic: ['erp', 'org', 'batches', 'degrees', 'programMaster', 'sections', 'institution', 'academicSessions', 'grading', 'timetable'],
  sis: ['sis', 'sisRecords', 'sisEnrollment', 'sisAcademicRecords', 'sisProgression', 'sisAttendance', 'sisOperations'],
} as const;
const keySchema = z.enum(['academic', 'sis']);
const saveSchema = z.object({
  revision: z.number().int().nonnegative(),
  data: z.record(z.string(), z.unknown()),
}).strict();
const actorId = (request: Request): number | null => request.authenticatedUser?.id ?? null;

function decodeWorkspaceData(value: unknown): Record<string, unknown> {
  let decoded = value;
  if (typeof decoded === 'string') {
    try {
      decoded = JSON.parse(decoded) as unknown;
    } catch {
      throw new Error('Stored module workspace data is not valid JSON.');
    }
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    throw new Error('Stored module workspace data must be a JSON object.');
  }
  return decoded as Record<string, unknown>;
}

router.get('/admin/module-workspaces/:workspace', requireAuth, requireWorkspaceRole, async (request, response) => {
  const parsed = keySchema.safeParse(request.params.workspace);
  if (!parsed.success) {
    response.status(400).json({ success: false, message: 'Unknown module workspace', errors: parsed.error.issues });
    return;
  }
  const workspace = await AdminModuleWorkspace.findByPk(parsed.data);
  response.json({
    success: true,
    message: 'Module workspace retrieved',
    data: { data: workspace ? decodeWorkspaceData(workspace.data) : {}, revision: workspace?.revision ?? 0 },
  });
});

router.put('/admin/module-workspaces/:workspace', requireAuth, requireWorkspaceRole, async (request, response) => {
  const parsedKey = keySchema.safeParse(request.params.workspace);
  const parsedBody = saveSchema.safeParse(request.body);
  if (!parsedKey.success || !parsedBody.success) {
    response.status(400).json({
      success: false,
      message: 'Invalid module workspace data',
      errors: [...(parsedKey.success ? [] : parsedKey.error.issues), ...(parsedBody.success ? [] : parsedBody.error.issues)],
    });
    return;
  }

  const workspaceKey: AdminWorkspaceKey = parsedKey.data;
  const allowed = new Set<string>(keys[workspaceKey]);
  const invalidKeys = Object.keys(parsedBody.data.data).filter((key) => !allowed.has(key));
  if (invalidKeys.length) {
    response.status(400).json({ success: false, message: 'Workspace contains unsupported module state', errors: invalidKeys });
    return;
  }
  if (Buffer.byteLength(JSON.stringify(parsedBody.data.data), 'utf8') > 700_000) {
    response.status(413).json({ success: false, message: 'Module workspace data exceeds the allowed size', errors: [] });
    return;
  }

  const result = await sequelize.transaction(async (transaction) => {
    const existing = await AdminModuleWorkspace.findByPk(workspaceKey, {
      transaction,
      lock: Transaction.LOCK.UPDATE,
    });
    if (!existing) {
      if (parsedBody.data.revision !== 0) return null;
      const created = await AdminModuleWorkspace.create({
        workspaceKey,
        data: parsedBody.data.data,
        revision: 1,
        updatedBy: actorId(request),
      }, { transaction });
      return created;
    }
    if (existing.revision !== parsedBody.data.revision) return null;
    await existing.update({
      data: parsedBody.data.data,
      revision: existing.revision + 1,
      updatedBy: actorId(request),
    }, { transaction });
    return existing;
  });

  if (!result) {
    response.status(409).json({ success: false, message: 'Workspace changed on the server; reload before saving', errors: [] });
    return;
  }
  response.json({
    success: true,
    message: 'Module workspace saved',
    data: { data: decodeWorkspaceData(result.data), revision: result.revision },
  });
});

export default router;
