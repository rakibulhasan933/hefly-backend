import {
  BadRequestException,
  Injectable,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import type { ZodType } from 'zod';

@Injectable()
export class ZodValidationPipe<TOutput> implements PipeTransform<unknown, TOutput> {
  constructor(private readonly schema: ZodType<TOutput>) {}

  transform(value: unknown, _metadata: ArgumentMetadata): TOutput {
    const parsed = this.schema.safeParse(value);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const path = first?.path?.length ? `${first.path.join('.')}: ` : '';
      const message = first ? `${path}${first.message}` : 'Validation failed';
      throw new BadRequestException({
        statusCode: 400,
        message,
        code: 'VALIDATION_ERROR',
      });
    }
    return parsed.data;
  }
}
