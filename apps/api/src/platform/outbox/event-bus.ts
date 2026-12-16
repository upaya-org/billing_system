import { Injectable, Logger } from '@nestjs/common';

/** An event as stored in integration.outbox_event and handed to subscribers. */
export interface OutboxEvent<P = Record<string, unknown>> {
  id: string;
  tenantId: string;
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: P;
  correlationId: string | null;
  createdAt: Date;
}

export type EventHandler = (event: OutboxEvent) => Promise<void>;

/**
 * In-process subscribers for outbox events. Events are written by SQL in the same
 * transaction as the change and delivered by the worker (task `outbox.dispatch`),
 * at least once. Handlers must therefore be idempotent.
 *
 * When a module is extracted into its own service, this is where a webhook or a
 * message broker publisher plugs in; the event rows and their contract stay the same.
 */
@Injectable()
export class EventBus {
  private readonly logger = new Logger(EventBus.name);
  private readonly handlers = new Map<string, EventHandler[]>();

  subscribe(eventType: string, name: string, handler: EventHandler): void {
    const list = this.handlers.get(eventType) ?? [];
    list.push(async (event) => {
      try {
        await handler(event);
      } catch (error) {
        this.logger.error(`handler ${name} failed for ${event.type} ${event.id}`);
        throw error; // let the job retry
      }
    });
    this.handlers.set(eventType, list);
  }

  async dispatch(event: OutboxEvent): Promise<void> {
    for (const handler of this.handlers.get(event.type) ?? []) await handler(event);
  }
}
