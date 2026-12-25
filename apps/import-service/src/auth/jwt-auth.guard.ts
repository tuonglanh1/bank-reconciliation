import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';

export type Scope = 'imports:read' | 'imports:write';
interface AccessToken {
  sub: string;
  scopes: string[];
}
type AuthenticatedRequest = Request & { client: AccessToken };

const SCOPE_KEY = 'required-scope';
export const RequireScope = (scope: Scope) => SetMetadata(SCOPE_KEY, scope);

export const ClientId = createParamDecorator(
  (_: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<AuthenticatedRequest>().client.sub,
);

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const [scheme, token] = request.headers.authorization?.split(' ') ?? [];
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Missing bearer token');

    try {
      request.client = await this.jwt.verifyAsync<AccessToken>(token, { algorithms: ['HS256'] });
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    const required = this.reflector.get<Scope>(SCOPE_KEY, context.getHandler());
    if (required && !request.client.scopes.includes(required)) {
      throw new ForbiddenException(`Missing scope ${required}`);
    }
    return true;
  }
}
