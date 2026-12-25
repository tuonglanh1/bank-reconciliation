import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { config } from '../../config';
import { RowErrorQuery } from '../infrastructure/row-error.query';

const sha256 = (value: string) => createHash('sha256').update(value).digest();

@Injectable()
export class InternalApiKeyGuard implements CanActivate {
  private readonly expected = sha256(`Bearer ${config.INTERNAL_API_KEY}`);

  canActivate(context: ExecutionContext): boolean {
    const { authorization = '' } = context.switchToHttp().getRequest<Request>().headers;
    if (!timingSafeEqual(sha256(authorization), this.expected)) throw new UnauthorizedException();
    return true;
  }
}

/** Called by import-service only; not meant to be reachable from outside the network. */
@Controller('internal/imports')
@UseGuards(InternalApiKeyGuard)
export class InternalImportsController {
  constructor(private readonly rowErrors: RowErrorQuery) {}

  @Get(':id/errors')
  errors(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('after', ParseIntPipe) after: number,
    @Query('limit', ParseIntPipe) limit: number,
  ) {
    return this.rowErrors.page(id, after, limit);
  }
}
