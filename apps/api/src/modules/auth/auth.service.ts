import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PoolClient } from 'pg';
import { AuthenticatedUser } from '../../common/types/request.types';
import { AppException } from '../../common/errors/app.exception';
import { generateOpaqueToken, sha256Hex } from '../../common/utils/hash.util';
import { normalizeClientIp } from '../../common/utils/ip.util';
import { verifyPassword } from '../../common/utils/password.util';
import { APP_CONFIG } from '../../config/config.module';
import { AppConfig } from '../../config/env.schema';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { AuthRepository } from './auth.repository';

export interface LoginContext {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly authRepo: AuthRepository,
    private readonly db: DatabaseService,
    private readonly jwtService: JwtService,
    private readonly auditService: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async login(
    identifier: string,
    password: string,
    deviceInfo: Record<string, unknown> | undefined,
    ctx: LoginContext,
  ) {
    const user = await this.authRepo.findUserByIdentifier(identifier);
    if (!user || !user.is_active) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'Invalid credentials or inactive user',
      );
    }

    const passwordValid = await verifyPassword(password, user.password_hash);
    if (!passwordValid) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'Invalid credentials or inactive user',
      );
    }

    const refreshToken = generateOpaqueToken(32);
    const refreshTokenHash = sha256Hex(refreshToken);
    const expiresAt = new Date(
      Date.now() + this.config.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
    );
    const safeIp = normalizeClientIp(ctx.ipAddress);

    const { sessionId, authUser } = await this.db.withTransaction(async (client) => {
      const session = await this.authRepo.createSession(
        {
          userId: user.id,
          refreshTokenHash,
          deviceInfo,
          ipAddress: safeIp,
          expiresAt,
        },
        client,
      );

      await this.authRepo.touchLastLogin(user.id, client);

      const loaded = await this.loadAuthenticatedUser(
        {
          id: user.id,
          sessionId: session.id,
          email: user.email,
          username: user.username,
          fullName: user.full_name,
          userType: user.user_type,
        },
        client,
      );

      await this.auditService.record(
        {
          actorUserId: user.id,
          actorType: 'USER',
          action: 'USER_LOGIN',
          entityType: 'user_session',
          entityId: session.id,
          metadata: { roles: loaded.roles },
          ipAddress: safeIp,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return { sessionId: session.id, authUser: loaded };
    });

    const accessToken = await this.signAccessToken(user.id, sessionId, user.user_type);

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer' as const,
      expiresIn: this.config.jwtAccessTtlSeconds,
      user: authUser,
    };
  }

  async refresh(refreshToken: string, ctx: LoginContext) {
    const incomingHash = sha256Hex(refreshToken.trim());
    const nextRefreshToken = generateOpaqueToken(32);
    const nextRefreshHash = sha256Hex(nextRefreshToken);
    const expiresAt = new Date(
      Date.now() + this.config.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
    );
    const safeIp = normalizeClientIp(ctx.ipAddress);

    const { sessionId, authUser } = await this.db.withTransaction(async (client) => {
      const existing = await this.authRepo.lockSessionByRefreshHash(incomingHash, client);
      if (
        !existing ||
        existing.revoked_at !== null ||
        new Date(existing.expires_at) <= new Date() ||
        !existing.user_is_active
      ) {
        throw new AppException(
          HttpStatus.UNAUTHORIZED,
          'SESSION_REVOKED',
          'Refresh token is invalid, expired, or revoked',
        );
      }

      await this.authRepo.revokeSession(existing.session_id, client);

      const created = await this.authRepo.createSession(
        {
          userId: existing.user_id,
          refreshTokenHash: nextRefreshHash,
          ipAddress: safeIp,
          expiresAt,
        },
        client,
      );

      const loaded = await this.loadAuthenticatedUser(
        {
          id: existing.user_id,
          sessionId: created.id,
          email: existing.email,
          username: existing.username,
          fullName: existing.full_name,
          userType: existing.user_type,
        },
        client,
      );

      await this.auditService.record(
        {
          actorUserId: existing.user_id,
          actorType: 'USER',
          action: 'USER_SESSION_REFRESHED',
          entityType: 'user_session',
          entityId: created.id,
          metadata: { replacedSessionId: existing.session_id },
          ipAddress: safeIp,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return { sessionId: created.id, authUser: loaded };
    });

    const accessToken = await this.signAccessToken(authUser.id, sessionId, authUser.userType);

    return {
      accessToken,
      refreshToken: nextRefreshToken,
      tokenType: 'Bearer' as const,
      expiresIn: this.config.jwtAccessTtlSeconds,
      user: authUser,
    };
  }

  async logout(user: AuthenticatedUser, ctx: LoginContext): Promise<{ revoked: true }> {
    await this.db.withTransaction(async (client) => {
      await this.authRepo.revokeSession(user.sessionId, client);
      await this.auditService.record(
        {
          actorUserId: user.id,
          actorType: 'USER',
          action: 'USER_LOGOUT',
          entityType: 'user_session',
          entityId: user.sessionId,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );
    });
    return { revoked: true };
  }

  async logoutAll(user: AuthenticatedUser, ctx: LoginContext): Promise<{ revokedCount: number }> {
    const revokedCount = await this.authRepo.revokeAllUserSessions(user.id);
    await this.auditService.record({
      actorUserId: user.id,
      actorType: 'USER',
      action: 'USER_LOGOUT_ALL',
      entityType: 'user',
      entityId: user.id,
      metadata: { revokedCount },
      ipAddress: ctx.ipAddress ?? null,
      userAgent: ctx.userAgent ?? null,
      requestId: ctx.requestId ?? null,
    });
    return { revokedCount };
  }

  async validateActiveSession(userId: string, sessionId: string): Promise<AuthenticatedUser> {
    const row = await this.authRepo.findSessionForValidation(sessionId, userId);
    if (!row || row.revoked_at !== null || new Date(row.expires_at) <= new Date()) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_REVOKED',
        'Session has expired or been revoked',
      );
    }

    if (!row.user_is_active) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'UNAUTHORIZED',
        'User account is inactive',
      );
    }

    return this.loadAuthenticatedUser({
      id: row.user_id,
      sessionId: row.session_id,
      email: row.email,
      username: row.username,
      fullName: row.full_name,
      userType: row.user_type,
    });
  }

  private async loadAuthenticatedUser(
    base: Omit<AuthenticatedUser, 'roles' | 'permissions' | 'branchIds' | 'branchAssignments'>,
    client?: PoolClient,
  ): Promise<AuthenticatedUser> {
    const [{ roles, permissions }, branchAssignments] = await Promise.all([
      this.authRepo.getUserRolesAndPermissions(base.id, client),
      this.authRepo.getUserBranchAssignments(base.id, client),
    ]);

    return {
      ...base,
      roles,
      permissions,
      branchIds: branchAssignments.map((b) => b.stockLocationId),
      branchAssignments,
    };
  }

  private async signAccessToken(
    userId: string,
    sessionId: string,
    userType: 'STAFF' | 'CUSTOMER',
  ): Promise<string> {
    return this.jwtService.signAsync(
      { sub: userId, sid: sessionId, type: userType },
      {
        secret: this.config.jwtAccessSecret,
        expiresIn: this.config.jwtAccessTtlSeconds,
      },
    );
  }
}
