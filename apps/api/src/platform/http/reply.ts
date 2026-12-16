import type { FastifyReply } from 'fastify';
import { WriteResult } from '../idempotency/idempotency.service';

/** Returns the body of an idempotent write and flags replays with a header. */
export function respond<T>(reply: FastifyReply, result: WriteResult<T>): T {
  if (result.replayed) reply.header('Idempotent-Replayed', 'true');
  return result.body;
}
