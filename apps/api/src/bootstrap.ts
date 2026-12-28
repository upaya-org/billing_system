import 'reflect-metadata';
import { Logger, Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { randomUUID } from 'node:crypto';
import { loadConfig } from './config';

/** Starts an HTTP server for the given root module. Shared by main.ts and main.ledger.ts. */
export async function bootstrapHttp(root: Type<unknown>, name: string): Promise<void> {
  const config = loadConfig();
  const adapter = new FastifyAdapter({
    bodyLimit: 2 * 1024 * 1024, // a 5000-line journal is well under this
    trustProxy: true, // behind the load balancer
    genReqId: () => randomUUID(),
  });
  const app = await NestFactory.create<NestFastifyApplication>(root, adapter, { bufferLogs: false });
  app.enableShutdownHooks();
  // Only when the web app is on another host (WEB_ORIGIN): that one origin, with cookies.
  if (config.webOrigin) {
    app.enableCors({
      origin: config.webOrigin,
      credentials: true,
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'Idempotency-Key', 'X-Correlation-Id'],
      maxAge: 600,
    });
  }
  await app.listen(config.port, '0.0.0.0');
  new Logger(name).log(`listening on port ${config.port} (${config.env})`);
}
