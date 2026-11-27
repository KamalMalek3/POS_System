import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { AppRequest, AuthenticatedUser } from '../types/request.types';

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser => {
    const request = ctx.switchToHttp().getRequest<AppRequest>();
    if (!request.user) {
      throw new Error('CurrentUser decorator accessed on an unauthenticated request');
    }
    return request.user;
  },
);
