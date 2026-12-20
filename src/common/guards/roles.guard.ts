import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AdminRole } from '../contracts.js';
import type { AuthenticatedUser } from '../decorators/current-user.decorator.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import {
  ADMIN_ROLES_KEY,
  USER_TYPE_KEY,
} from '../decorators/roles.decorator.js';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const requiredUserType = this.reflector.getAllAndOverride<
      'customer' | 'admin' | undefined
    >(USER_TYPE_KEY, [context.getHandler(), context.getClass()]);

    const requiredAdminRoles = this.reflector.getAllAndOverride<
      AdminRole[] | undefined
    >(ADMIN_ROLES_KEY, [context.getHandler(), context.getClass()]);

    if (!requiredUserType && !requiredAdminRoles?.length) {
      return true;
    }

    const req = context
      .switchToHttp()
      .getRequest<{ user?: AuthenticatedUser }>();
    const user = req.user;
    if (!user) {
      throw new ForbiddenException({
        statusCode: 403,
        message: 'Access denied',
        code: 'FORBIDDEN',
      });
    }

    if (requiredUserType && user.type !== requiredUserType) {
      throw new ForbiddenException({
        statusCode: 403,
        message: 'Access denied for this account type',
        code: 'FORBIDDEN',
      });
    }

    if (requiredAdminRoles?.length) {
      if (user.type !== 'admin' || !requiredAdminRoles.includes(user.role)) {
        throw new ForbiddenException({
          statusCode: 403,
          message: 'Insufficient admin permissions',
          code: 'FORBIDDEN',
        });
      }
    }

    return true;
  }
}
