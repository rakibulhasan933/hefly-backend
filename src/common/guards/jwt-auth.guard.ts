import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { and, eq, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import { jwtVerify } from 'jose';
import type { AppEnv } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import { InjectDb } from '../../db/database.module.js';
import { adminUsers, customers } from '../../db/schema/index.js';
import type { AuthenticatedUser } from '../decorators/current-user.decorator.js';
import { OPTIONAL_AUTH_KEY } from '../decorators/optional-auth.decorator.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { getAccessSecretKey } from '../utils/jwt-secrets.js';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService<AppEnv, true>,
    @InjectDb() private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const isOptionalAuth = this.reflector.getAllAndOverride<boolean>(
      OPTIONAL_AUTH_KEY,
      [context.getHandler(), context.getClass()],
    );

    const req = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthenticatedUser }>();
    const authHeader = req.header('authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      if (isOptionalAuth) return true;
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Authentication required',
        code: 'UNAUTHORIZED',
      });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      if (isOptionalAuth) return true;
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Authentication required',
        code: 'UNAUTHORIZED',
      });
    }

    let sub: string | undefined;
    let userType: string | undefined;
    try {
      const { payload } = await jwtVerify(
        token,
        getAccessSecretKey(this.config),
        { algorithms: ['HS256'] },
      );
      sub = typeof payload.sub === 'string' ? payload.sub : undefined;
      userType = typeof payload.type === 'string' ? payload.type : undefined;
    } catch {
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Invalid or expired token',
        code: 'INVALID_TOKEN',
      });
    }

    if (!sub || (userType !== 'customer' && userType !== 'admin')) {
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Invalid token claims',
        code: 'INVALID_TOKEN',
      });
    }

    if (userType === 'admin') {
      const [admin] = await this.db
        .select({
          id: adminUsers.id,
          email: adminUsers.email,
          name: adminUsers.name,
          role: adminUsers.role,
          isActive: adminUsers.isActive,
        })
        .from(adminUsers)
        .where(eq(adminUsers.id, sub))
        .limit(1);

      if (!admin || !admin.isActive) {
        throw new UnauthorizedException({
          statusCode: 401,
          message: 'Account is inactive or unavailable',
          code: 'UNAUTHORIZED',
        });
      }

      req.user = {
        type: 'admin',
        id: admin.id,
        email: admin.email,
        name: admin.name,
        role: admin.role,
      };
      return true;
    }

    const [customer] = await this.db
      .select({
        id: customers.id,
        email: customers.email,
        name: customers.name,
        emailVerifiedAt: customers.emailVerifiedAt,
      })
      .from(customers)
      .where(and(eq(customers.id, sub), isNull(customers.deletedAt)))
      .limit(1);

    if (!customer || !customer.emailVerifiedAt) {
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Account unavailable or email not verified',
        code: 'UNAUTHORIZED',
      });
    }

    req.user = {
      type: 'customer',
      id: customer.id,
      email: customer.email,
      name: customer.name,
    };
    return true;
  }
}
