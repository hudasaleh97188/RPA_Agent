import type { NextFunction, Request, Response } from 'express';
import type pg from 'pg';

export type Role = 'builder' | 'approver' | 'operator' | 'auditor' | 'admin';
export interface User { id: number; name: string; email: string; role: Role }
declare module 'express-serve-static-core' { interface Request { user?: User } }

/**
 * Development sign-in: the console sends `x-user-id`. This is NOT secure and exists only until
 * OIDC (Entra ID) is added in phase 5. It refuses to run in production unless AUTH_MODE=dev is set on purpose.
 */
export function devAuthAllowed(): boolean {
  return process.env.NODE_ENV !== 'production' || process.env.AUTH_MODE === 'dev';
}

export function authenticate(pool: pg.Pool) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!devAuthAllowed()) return void res.status(501).json({ error: 'OIDC sign-in is not configured' });
    const id = Number(req.header('x-user-id'));
    if (!Number.isInteger(id)) return void res.status(401).json({ error: 'Not signed in' });
    const { rows } = await pool.query('select id, name, email, role from users where id = $1', [id]);
    if (!rows[0]) return void res.status(401).json({ error: 'Unknown user' });
    req.user = rows[0];
    next();
  };
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) return void res.status(403).json({ error: `Requires role: ${roles.join(' or ')}` });
    next();
  };
}
