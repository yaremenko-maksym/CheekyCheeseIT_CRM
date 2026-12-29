/**
 * MailerModule — the only owner of `ResendMailerService`.
 *
 * Split out in position 7a, and not for looks: `NotificationsModule` needed the very
 * same sender, and it cannot import `ContactModule` to get it, because that would make
 * the cycle
 * `notifications → contact → vacancies → notifications`
 * (`ContactModule` imports `VacanciesModule` for `TurnstileService`, and
 * `VacanciesModule` imports `NotificationsModule` for a vacancy application).
 * `app.module.container.spec.ts` would have caught the cycle, exactly as it caught an
 * unneeded import of `AuthModule` in position 6.
 *
 * The other option, declaring `ResendMailerService` as a provider in
 * `NotificationsModule` too, would give TWO instances of one HTTP wrapper and two
 * "RESEND_API_KEY is not configured" warnings at boot. A separate module keeps it at
 * one.
 *
 * The module has no dependencies: `ResendMailerService` needs only `ConfigService`,
 * and that one is global.
 */
import { Module } from '@nestjs/common'
import { ResendMailerService } from './resend-mailer.service'

@Module({
  providers: [ResendMailerService],
  exports: [ResendMailerService],
})
export class MailerModule {}
