import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AppRequest, AuthenticatedUser } from '../../common/types/request.types';
import { LoginDto, RefreshTokenDto } from './auth.dto';
import { AuthService } from './auth.service';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Authenticate user and create server-side session' })
  login(@Body() dto: LoginDto, @Req() req: AppRequest) {
    return this.authService.login(dto.identifier, dto.password, dto.deviceInfo, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate refresh token and issue a new access token' })
  refresh(@Body() dto: RefreshTokenDto, @Req() req: AppRequest) {
    return this.authService.refresh(dto.refreshToken, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @ApiBearerAuth()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke current server-side session' })
  logout(@CurrentUser() user: AuthenticatedUser, @Req() req: AppRequest) {
    return this.authService.logout(user, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @ApiBearerAuth()
  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke all active sessions for current user' })
  logoutAll(@CurrentUser() user: AuthenticatedUser, @Req() req: AppRequest) {
    return this.authService.logoutAll(user, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @ApiBearerAuth()
  @Get('me')
  @ApiOperation({ summary: 'Return authenticated user profile, roles, permissions, and branches' })
  me(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }
}
