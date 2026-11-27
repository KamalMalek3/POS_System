import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MinLength } from 'class-validator';

export class LoginDto {
  @ApiProperty({ example: 'admin@pos.local', description: 'Email or username' })
  @IsString()
  @MinLength(1)
  identifier!: string;

  @ApiProperty({ example: 'ChangeMe123!' })
  @IsString()
  @MinLength(1)
  password!: string;

  @ApiPropertyOptional({ example: { terminal: 'POS-BR01' } })
  @IsOptional()
  deviceInfo?: Record<string, unknown>;
}

export class RefreshTokenDto {
  @ApiProperty()
  @IsString()
  @MinLength(16)
  refreshToken!: string;
}
