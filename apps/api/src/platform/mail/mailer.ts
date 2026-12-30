import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../../config';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/**
 * Sends plain-text email: AWS SES v2 (MAIL_TRANSPORT=ses; credentials from the standard AWS
 * chain: environment, profile or instance role) or the API log (MAIL_TRANSPORT=log, development).
 * The log copy carries the code or link, so it is refused in production by config.
 */
@Injectable()
export class Mailer {
  private readonly logger = new Logger(Mailer.name);
  private readonly ses?: SESv2Client;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    if (config.mail.transport === 'ses') this.ses = new SESv2Client({ region: config.mail.region });
  }

  async send(mail: Mail): Promise<void> {
    if (!this.ses) {
      this.logger.log(`email (log transport) to ${mail.to}: ${mail.subject}\n${mail.text}`);
      return;
    }
    await this.ses.send(
      new SendEmailCommand({
        FromEmailAddress: this.config.mail.from,
        Destination: { ToAddresses: [mail.to] },
        Content: { Simple: { Subject: { Data: mail.subject, Charset: 'UTF-8' }, Body: { Text: { Data: mail.text, Charset: 'UTF-8' } } } },
      }),
    );
  }
}
