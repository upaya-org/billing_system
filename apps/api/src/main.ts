import { AppModule } from './app.module';
import { bootstrapHttp } from './bootstrap';

// The platform API (all modules). This is what the pilot deploys.
void bootstrapHttp(AppModule, 'api');
