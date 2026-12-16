import { Controller, Get } from '@nestjs/common';
import { sql } from 'kysely';
import { Public } from './auth/permissions';
import { DatabaseService } from './database/database.service';

@Controller('health')
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  /** Liveness: the process is up. */
  @Public()
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness: the database answers. Reveals nothing else. */
  @Public()
  @Get('ready')
  async ready(): Promise<{ status: 'ok' }> {
    await sql`SELECT 1`.execute(this.database.db);
    return { status: 'ok' };
  }
}
