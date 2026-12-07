import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { BookingConfirmation, LessonStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from './notifications.service';

/** За скільки до початку створюється нагадування. 24 години — поза MVP notifications. */
export const LESSON_REMINDER_LEAD_MS = 2 * 60 * 60 * 1000;
/**
 * Скільки ще після позначки «рівно за 2 години» тік встигає створити рядок.
 * Довший простій цю позначку пропускає: текст «через 2 години» вже був би неправдою.
 */
export const LESSON_REMINDER_GRACE_MS = 5 * 60 * 1000;
const POLL_INTERVAL_MS = 60_000;

function unknownError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  if (typeof error === 'string') {
    return new Error(error);
  }
  return new Error('Unknown error');
}

/**
 * In-app нагадування учасникам за 2 години до заняття.
 * Теорія — SCHEDULED, викладач групи і студенти з активним зарахуванням.
 * Практика — SCHEDULED і CONFIRMED, студент і інструктор. PENDING не нагадуємо:
 * такий запит у цю ж мить якраз відхиляється.
 * Повтор тіка не плодить рядки: dedupeKey містить заняття і його час.
 */
@Injectable()
export class LessonReminderJob
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(LessonReminderJob.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.tick();
    }, POLL_INTERVAL_MS);
    this.timer.unref();
    void this.tick();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Скільки занять віддано в створення сповіщень. Повтор того самого часу — 0 нових рядків. */
  async remindDue(now: Date = new Date()): Promise<number> {
    const from = new Date(
      now.getTime() + LESSON_REMINDER_LEAD_MS - LESSON_REMINDER_GRACE_MS,
    );
    const to = new Date(now.getTime() + LESSON_REMINDER_LEAD_MS);
    const scheduledAt = { gt: from, lte: to };
    const [theory, practice] = await Promise.all([
      this.prisma.lesson.findMany({
        where: { status: LessonStatus.SCHEDULED, scheduledAt },
        select: {
          id: true,
          organizationId: true,
          groupId: true,
          topic: true,
          scheduledAt: true,
        },
      }),
      this.prisma.drivingLesson.findMany({
        where: {
          status: LessonStatus.SCHEDULED,
          confirmationStatus: BookingConfirmation.CONFIRMED,
          scheduledAt,
        },
        select: {
          id: true,
          organizationId: true,
          studentId: true,
          instructorId: true,
          scheduledAt: true,
        },
      }),
    ]);

    for (const lesson of theory) {
      await this.notifications.emit({
        kind: 'lesson.reminder',
        organizationId: lesson.organizationId,
        actorId: 'system',
        system: true,
        lessonId: lesson.id,
        scheduledAt: lesson.scheduledAt,
        lessonType: 'THEORY',
        groupId: lesson.groupId,
        topic: lesson.topic,
      });
    }
    for (const lesson of practice) {
      await this.notifications.emit({
        kind: 'lesson.reminder',
        organizationId: lesson.organizationId,
        actorId: 'system',
        system: true,
        lessonId: lesson.id,
        scheduledAt: lesson.scheduledAt,
        lessonType: 'PRACTICE',
        studentId: lesson.studentId,
        instructorId: lesson.instructorId,
      });
    }

    const count = theory.length + practice.length;
    if (count > 0) {
      this.logger.log(`Lesson reminders dispatched count=${count}`);
    }
    return count;
  }

  private async tick(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      await this.remindDue();
    } catch (error) {
      const err = unknownError(error);
      this.logger.error(
        `Failed to dispatch lesson reminders: ${err.message}`,
        err.stack,
      );
    } finally {
      this.running = false;
    }
  }
}
