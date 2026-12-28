import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../../config';
import { AppError } from '../http/errors';

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  end_session_endpoint?: string;
}

export interface LoginState {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  exp: number;
}

/**
 * The API as a confidential OIDC client of the realm: Authorization Code with PKCE
 * (S256), state and nonce. Endpoints come from the issuer's discovery document.
 */
@Injectable()
export class OidcClient {
  private discovery?: Promise<Discovery>;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  newLogin(returnTo: string): LoginState {
    return {
      state: randomBytes(24).toString('base64url'),
      nonce: randomBytes(24).toString('base64url'),
      verifier: randomBytes(48).toString('base64url'),
      returnTo,
      exp: Date.now() + 10 * 60_000,
    };
  }

  async authorizationUrl(login: LoginState): Promise<string> {
    const bff = this.bff();
    const url = new URL((await this.endpoints()).authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: bff.clientId,
      redirect_uri: bff.redirectUri,
      scope: 'openid profile email',
      state: login.state,
      nonce: login.nonce,
      code_challenge: createHash('sha256').update(login.verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  /** Swaps the code for tokens at the token endpoint (client_secret_basic). */
  async exchange(code: string, verifier: string): Promise<{ accessToken: string; idToken: string }> {
    const bff = this.bff();
    const response = await fetch((await this.endpoints()).token_endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${encodeURIComponent(bff.clientId)}:${encodeURIComponent(bff.clientSecret)}`).toString('base64')}`,
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: bff.redirectUri, code_verifier: verifier }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new AppError(401, 'UNAUTHENTICATED', 'sign-in could not be completed; try again');
    const body = (await response.json()) as { access_token?: string; id_token?: string };
    if (!body.access_token || !body.id_token) throw new AppError(401, 'UNAUTHENTICATED', 'sign-in could not be completed; try again');
    return { accessToken: body.access_token, idToken: body.id_token };
  }

  /**
   * Keycloak's sign-out page, which ends the Keycloak session too, so the next sign-in asks for
   * the password again. Without an id_token_hint Keycloak asks "Do you want to log out?" first.
   * The return address must be in the client's "Valid post logout redirect URIs".
   */
  async logoutUrl(): Promise<string | null> {
    const bff = this.bff();
    const endpoint = (await this.endpoints()).end_session_endpoint;
    if (!endpoint) return null;
    const url = new URL(endpoint);
    url.search = new URLSearchParams({ client_id: bff.clientId, post_logout_redirect_uri: `${bff.webOrigin}/` }).toString();
    return url.toString();
  }

  private endpoints(): Promise<Discovery> {
    this.discovery ??= fetch(`${this.config.auth.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(10_000),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(`discovery returned ${r.status}`);
        return (await r.json()) as Discovery;
      })
      .catch((error: unknown) => {
        this.discovery = undefined; // retry on the next login
        throw new AppError(503, 'IDENTITY_PROVIDER_UNAVAILABLE', `the sign-in service is not reachable: ${(error as Error).message}`);
      });
    return this.discovery;
  }

  private bff() {
    if (!this.config.bff) throw new AppError(404, 'NOT_FOUND', 'browser sign-in is not configured');
    return this.config.bff;
  }
}
