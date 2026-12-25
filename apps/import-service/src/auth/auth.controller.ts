import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { z } from 'zod';
import { config } from '../config';
import { ApiClientRegistry } from './api-client.registry';

const tokenRequest = z.object({
  clientId: z.string().min(1).max(100),
  clientSecret: z.string().min(1).max(200),
});

@Controller('auth')
export class AuthController {
  constructor(
    private readonly clients: ApiClientRegistry,
    private readonly jwt: JwtService,
  ) {}

  @Post('token')
  @HttpCode(200)
  async issueToken(@Body() body: unknown) {
    const request = tokenRequest.safeParse(body);
    if (!request.success) throw new BadRequestException('clientId and clientSecret are required');

    const client = await this.clients.authenticate(request.data.clientId, request.data.clientSecret);
    if (!client) throw new UnauthorizedException('Invalid client credentials');

    return {
      accessToken: await this.jwt.signAsync({ sub: client.clientId, scopes: client.scopes }),
      tokenType: 'Bearer',
      expiresIn: config.JWT_TTL_SECONDS,
    };
  }
}
