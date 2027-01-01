/**
 * ContactModule — task-landing-contact-and-hiring-strip.
 *
 * Reuses (does not duplicate):
 *   - `TurnstileService` from `VacanciesModule` (now exported there — see
 *     that module's doc comment) for the anti-spam Cloudflare Turnstile check.
 *   - `TelemetryErrorsService` from `TelemetryModule` to log a final send
 *     failure (so it surfaces in the telemetry digest).
 *
 * `ResendMailerService` is exported (task-user-emails-invite) — `UsersModule`
 * imports this module to reuse the SAME Resend HTTP wrapper for the
 * personal-email invite send, rather than standing up a second one.
 */
import { Module } from '@nestjs/common'
import { TelemetryModule } from '../telemetry/telemetry.module'
import { VacanciesModule } from '../vacancies/vacancies.module'
import { ContactController } from './contact.controller'
import { ContactService } from './contact.service'
import { MailerModule } from './mailer.module'

@Module({
  // `ResendMailerService` moved to `MailerModule` (position 7a): `NotificationsModule`
  // needed the same sender, and importing THIS module there would have closed the cycle
  // notifications → contact → vacancies → notifications. The re-export leaves
  // `UsersModule` (which imports us for the invites) unchanged.
  imports: [MailerModule, VacanciesModule, TelemetryModule],
  controllers: [ContactController],
  providers: [ContactService],
  exports: [MailerModule],
})
export class ContactModule {}
