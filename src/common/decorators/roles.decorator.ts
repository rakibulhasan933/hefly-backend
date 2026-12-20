import { SetMetadata } from '@nestjs/common';
import type { AdminRole } from '../contracts.js';

export const USER_TYPE_KEY = 'userType';
export const ADMIN_ROLES_KEY = 'adminRoles';

export const RequireUserType = (userType: 'customer' | 'admin') =>
  SetMetadata(USER_TYPE_KEY, userType);

export const RequireAdminRoles = (...roles: AdminRole[]) =>
  SetMetadata(ADMIN_ROLES_KEY, roles);
