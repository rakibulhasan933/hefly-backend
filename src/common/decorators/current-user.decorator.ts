import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { AdminRole } from '../contracts.js';

export type AuthenticatedUser =
  | {
      type: 'customer';
      id: string;
      email: string;
      name: string;
    }
  | {
      type: 'admin';
      id: string;
      email: string;
      name: string;
      role: AdminRole;
    };

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser | undefined => {
    const request = ctx
      .switchToHttp()
      .getRequest<{ user?: AuthenticatedUser }>();
    return request.user;
  },
);
