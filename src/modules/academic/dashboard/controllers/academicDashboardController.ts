import type { Request, Response } from 'express';
import { fail, ok } from '../../../../lib/apiHelpers.js';
import { dashboard } from '../services/academicDashboardService.js';
export async function academicDashboard(_request: Request, response: Response): Promise<void> { try { ok(response, 'Academic dashboard retrieved', await dashboard()); } catch (error) { fail(response, error instanceof Error ? error.message : 'Academic dashboard could not be loaded', [], 500); } }
