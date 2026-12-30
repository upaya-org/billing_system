import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../../config';
import { AppError } from '../http/errors';
import { parse } from '../http/validation';
import { readCookie, safeEqual, serializeCookie } from './cookies';
import { Public } from './permissions';
import { SessionStore } from './sessions';
import { SignInService } from './sign-in.service';

const Email = z.string().trim().min(3).max(254);
const Login = z.strictObject({ email: Email, password: z.string().min(1).max(128) });
const Code = z.strictObject({ challenge: z.string().min(1).max(100), code: z.string().trim().min(1).max(10) });
const Forgot = z.strictObject({ email: Email });
const SetPassword = z.strictObject({ token: z.string().min(1).max(100), password: z.string().min(1).max(200) });

/**
 * Browser sign-in (security 2.3, QA plan item 4). The browser never holds a token: it posts the
 * email and password to /auth/login, then the emailed code to /auth/mfa when 2FA applies, and gets
 * an HttpOnly session cookie. /bff/session gives the SPA the user, permissions and CSRF token.
 *
 * These routes are @Public because they establish or end the session themselves.
 */
@Controller()
export class BffController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly sessions: SessionStore,
    private readonly signIn: SignInService,
  ) {}

  @Post('auth/login')
  @Public()
  @HttpCode(200)
  async login(@Req() request: FastifyRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    this.requireSessions();
    const { email, password } = parse(Login, body);
    const result = await this.signIn.login(email, password, this.client(request));
    reply.header('cache-control', 'no-store');
    if (result.status === 'mfaRequired') return { status: result.status, challenge: result.challenge, sentTo: result.sentTo };
    this.setSession(reply, result.session);
    return { status: result.status };
  }

  @Post('auth/mfa')
  @Public()
  @HttpCode(200)
  async mfa(@Req() request: FastifyRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    this.requireSessions();
    const { challenge, code } = parse(Code, body);
    const session = await this.signIn.verifyCode(challenge, code, this.client(request));
    reply.header('cache-control', 'no-store');
    this.setSession(reply, session);
    return { status: 'signedIn' };
  }

  @Post('auth/password/forgot')
  @Public()
  @HttpCode(202)
  async forgot(@Body() body: unknown) {
    this.requireSessions();
    await this.signIn.forgot(parse(Forgot, body).email);
    return { status: 'sent', message: 'if the email has an account, a reset link is on its way' };
  }

  @Post('auth/password/set')
  @Public()
  @HttpCode(200)
  async setPassword(@Body() body: unknown) {
    this.requireSessions();
    const { token, password } = parse(SetPassword, body);
    await this.signIn.setPassword(token, password);
    return { status: 'passwordSet' };
  }

  @Get('bff/session')
  @Public()
  async session(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    if (!this.sessions.enabled) throw new AppError(401, 'UNAUTHENTICATED', 'browser sign-in is not configured');
    const s = await this.sessions.resolve(readCookie(request.headers.cookie, this.sessions.cookie));
    if (!s) throw new AppError(401, 'UNAUTHENTICATED', 'not signed in');
    return {
      user: { id: s.principalId, name: s.displayName },
      permissions: [...s.permissions].sort(),
      csrfToken: s.csrfToken,
      expiresAt: s.absoluteExpiresAt.toISOString(),
      idleExpiresAt: s.idleExpiresAt.toISOString(),
    };
  }

  /** Ends the session whether or not one existed. Needs the CSRF token, so another site cannot sign a user out. */
  @Post('bff/logout')
  @Public()
  @HttpCode(200)
  async logout(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const id = readCookie(request.headers.cookie, this.sessions.cookie);
    if (id && this.sessions.enabled) {
      const csrf = request.headers['x-csrf-token'];
      if (typeof csrf !== 'string' || !safeEqual(csrf, this.sessions.csrfToken(id))) {
        throw new AppError(403, 'CSRF_TOKEN_INVALID', 'the X-CSRF-Token header is missing or wrong');
      }
      await this.sessions.revoke(id);
    }
    reply.header('set-cookie', serializeCookie(this.sessions.cookie, '', { secure: this.secure, maxAgeSeconds: 0 }));
    return { logoutUrl: null };
  }

  private setSession(reply: FastifyReply, session: { id: string; maxAgeSeconds: number }) {
    reply.header('set-cookie', serializeCookie(this.sessions.cookie, session.id, { secure: this.secure, maxAgeSeconds: session.maxAgeSeconds }));
  }

  private client(request: FastifyRequest) {
    return { ip: request.ip, userAgent: request.headers['user-agent'] };
  }

  private requireSessions() {
    if (!this.sessions.enabled) throw new AppError(404, 'NOT_FOUND', 'browser sign-in is not configured');
  }

  private get secure() {
    return this.config.bff?.secureCookies ?? true;
  }
}
