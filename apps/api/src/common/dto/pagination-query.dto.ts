import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationMeta } from '@pos/shared';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class PaginationQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;

  get offset(): number {
    return (this.page - 1) * this.limit;
  }

  toMeta(total: number): PaginationMeta {
    return {
      page: this.page,
      limit: this.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / this.limit),
    };
  }
}
