import {
  Controller,
  DefaultValuePipe,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ClientId, JwtAuthGuard, RequireScope } from '../../auth/jwt-auth.guard';
import { config } from '../../config';
import { CreateImportUseCase } from '../application/create-import.usecase';
import { ImportView } from '../domain/import';
import { ImportRepository } from '../infrastructure/import.repository';
import { TransactionServiceClient } from '../infrastructure/transaction-service.client';
import { ImportErrorFilter } from './import-error.filter';
import { receiveFile } from './multipart';

@Controller('imports')
@UseGuards(JwtAuthGuard)
@UseFilters(ImportErrorFilter)
export class ImportsController {
  constructor(
    private readonly createImport: CreateImportUseCase,
    private readonly imports: ImportRepository,
    private readonly transactionService: TransactionServiceClient,
  ) {}

  @Post()
  @HttpCode(202)
  @RequireScope('imports:write')
  async upload(
    @ClientId() clientId: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { importId } = await receiveFile(request, config.MAX_UPLOAD_BYTES, (file) =>
      this.createImport.execute(clientId, file),
    );
    response.location(`/imports/${importId}`);
    return { importId, status: 'QUEUED' };
  }

  @Get(':id')
  @RequireScope('imports:read')
  async status(@ClientId() clientId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.getOwned(id, clientId);
  }

  @Get(':id/errors')
  @RequireScope('imports:read')
  async errors(
    @ClientId() clientId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('after', new DefaultValuePipe(0), ParseIntPipe) after: number,
    @Query('limit', new DefaultValuePipe(100), ParseIntPipe) limit: number,
  ) {
    await this.getOwned(id, clientId);
    return this.transactionService.getRowErrors(id, after, Math.min(Math.max(limit, 1), 1000));
  }

  private async getOwned(id: string, clientId: string): Promise<ImportView> {
    const found = await this.imports.findForClient(id, clientId);
    if (!found) throw new NotFoundException('Import not found');
    return found;
  }
}
