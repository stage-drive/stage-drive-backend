import { Logger } from '@nestjs/common';
import { BookingConfirmation, LessonStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  LESSON_REMINDER_GRACE_MS,
  LESSON_REMINDER_LEAD_MS,
  LessonReminderJob,
} from './lesson-reminder.job';
import { NotificationsService } from './notifications.service';

const NOW = new Date('2026-12-04T10:00:00.000Z');

describe('LessonReminderJob', () => {
  const prisma = {
    lesson: { findMany: jest.fn() },
    drivingLesson: { findMany: jest.fn() },
  };
  const notifications = { emit: jest.fn() };
  let job: LessonReminderJob;
  let log: jest.SpyInstance;
  let errorLog: jest.SpyInstance;

  const theory = {
    id: 'theory-1',
    organizationId: 'org-1',
    groupId: 'group-1',
    topic: 'ПДР',
    scheduledAt: new Date('2026-12-04T12:00:00.000Z'),
  };
  const practice = {
    id: 'practice-1',
    organizationId: 'org-1',
    studentId: 'student-1',
    instructorId: 'instructor-1',
    scheduledAt: new Date('2026-12-04T11:58:00.000Z'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.lesson.findMany.mockResolvedValue([]);
    prisma.drivingLesson.findMany.mockResolvedValue([]);
    notifications.emit.mockResolvedValue(undefined);
    log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    job = new LessonReminderJob(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
    );
  });

  afterEach(() => {
    job.onModuleDestroy();
    jest.useRealTimers();
    log.mockRestore();
    errorLog.mockRestore();
  });

  it('dispatches a 2 hour reminder for a scheduled theory lesson and a confirmed practice', async () => {
    prisma.lesson.findMany.mockResolvedValue([theory]);
    prisma.drivingLesson.findMany.mockResolvedValue([practice]);

    await expect(job.remindDue(NOW)).resolves.toBe(2);

    const from = new Date(
      NOW.getTime() + LESSON_REMINDER_LEAD_MS - LESSON_REMINDER_GRACE_MS,
    );
    const to = new Date(NOW.getTime() + LESSON_REMINDER_LEAD_MS);
    expect(prisma.lesson.findMany).toHaveBeenCalledWith({
      where: {
        status: LessonStatus.SCHEDULED,
        scheduledAt: { gt: from, lte: to },
      },
      select: {
        id: true,
        organizationId: true,
        groupId: true,
        topic: true,
        scheduledAt: true,
      },
    });
    expect(prisma.drivingLesson.findMany).toHaveBeenCalledWith({
      where: {
        status: LessonStatus.SCHEDULED,
        confirmationStatus: BookingConfirmation.CONFIRMED,
        scheduledAt: { gt: from, lte: to },
      },
      select: {
        id: true,
        organizationId: true,
        studentId: true,
        instructorId: true,
        scheduledAt: true,
      },
    });
    expect(notifications.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'lesson.reminder',
        lessonType: 'THEORY',
        lessonId: theory.id,
        system: true,
      }),
    );
    expect(notifications.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'lesson.reminder',
        lessonType: 'PRACTICE',
        lessonId: practice.id,
        studentId: practice.studentId,
        instructorId: practice.instructorId,
        system: true,
      }),
    );
    expect(log).toHaveBeenCalledWith('Lesson reminders dispatched count=2');
  });

  it('logs nothing when no lesson is due', async () => {
    await expect(job.remindDue(NOW)).resolves.toBe(0);
    expect(notifications.emit).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('runs on bootstrap and then every minute until destroyed', async () => {
    jest.useFakeTimers({ now: NOW });

    job.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(prisma.lesson.findMany).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(60_000);
    expect(prisma.lesson.findMany).toHaveBeenCalledTimes(2);

    job.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(prisma.lesson.findMany).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run and keeps going', async () => {
    jest.useFakeTimers({ now: NOW });
    prisma.lesson.findMany
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValue([]);

    job.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(errorLog).toHaveBeenCalledWith(
      'Failed to dispatch lesson reminders: connection lost',
      expect.any(String),
    );

    await jest.advanceTimersByTimeAsync(60_000);
    expect(prisma.lesson.findMany).toHaveBeenCalledTimes(2);
  });

  it('skips a tick while the previous run is still going', async () => {
    jest.useFakeTimers({ now: NOW });
    let finish: () => void = () => undefined;
    prisma.lesson.findMany.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([]);
        }),
    );

    job.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(prisma.lesson.findMany).toHaveBeenCalledTimes(1);

    finish();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(prisma.lesson.findMany).toHaveBeenCalledTimes(2);
  });
});
