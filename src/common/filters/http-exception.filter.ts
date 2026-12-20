import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';

@Catch()
export class GlobalHttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalHttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const body = exception.getResponse();

      if (typeof body === 'object' && body !== null) {
        const record = body as Record<string, unknown>;
        const rawMsg = record.message;
        const message = Array.isArray(rawMsg)
          ? rawMsg.join('; ')
          : typeof rawMsg === 'string'
            ? rawMsg
            : exception.message;
        const code = typeof record.code === 'string' ? record.code : undefined;

        response.status(statusCode).json({
          statusCode,
          message,
          ...(code ? { code } : {}),
        });
        return;
      }

      response.status(statusCode).json({
        statusCode,
        message: typeof body === 'string' ? body : exception.message,
      });
      return;
    }

    this.logger.error(
      'Unhandled exception',
      exception instanceof Error ? exception.stack : String(exception),
    );

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Internal server error',
      code: 'INTERNAL_ERROR',
    });
  }
}
