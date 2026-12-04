import { Logger } from '@nestjs/common';
import { BookingConfirmation, LessonStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  BOOKING_EXPIRED_REASON,
  PracticeRequestExpiryJob,
} from './practice-request-expiry.job';

const NOW = new Date('2026-11-10T10:00:00.000Z');

describe('PracticeRequestExpiryJob', () => {
  const prisma = {
    drivingLesson: { findMany: jest.fn(), updateMany: jest.fn() },
  };
  const notifications = { emit: jest.fn() };
  let job: PracticeRequestExpiryJob;
  let log: jest.SpyInstance;
  let errorLog: jest.SpyInstance;

  const dueLesson = {
    id: 'lesson-1',
    organizationId: 'org-1',
    studentId: 'student-1',
    instructorId: 'instructor-1',
    scheduledAt: new Date('2026-11-10T11:00:00.000Z'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.drivingLesson.findMany.mockResolvedValue([]);
    prisma.drivingLesson.updateMany.mockResolvedValue({ count: 0 });
    notifications.emit.mockResolvedValue(undefined);
    log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    job = new PracticeRequestExpiryJob(
      prisma as unknown as PrismaService,
      notifications as never,
    );
  });

  afterEach(() => {
    job.onModuleDestroy();
    jest.useRealTimers();
    log.mockRestore();
    errorLog.mockRestore();
  });

  it('rejects a pending request that starts within 2 hours and notifies the student', async () => {
    prisma.drivingLesson.findMany.mockResolvedValue([dueLesson]);
    prisma.drivingLesson.updateMany.mockResolvedValue({ count: 1 });

    await expect(job.expireOverdue(NOW)).resolves.toBe(1);

    expect(prisma.drivingLesson.findMany).toHaveBeenCalledWith({
      where: {
        status: LessonStatus.SCHEDULED,
        confirmationStatus: BookingConfirmation.PENDING,
        scheduledAt: { lte: new Date('2026-11-10T12:00:00.000Z') },
      },
      select: {
        id: true,
        organizationId: true,
        studentId: true,
        instructorId: true,
        scheduledAt: true,
      },
    });
    expect(prisma.drivingLesson.updateMany).toHaveBeenCalledWith({
      where: {
        id: dueLesson.id,
        status: LessonStatus.SCHEDULED,
        confirmationStatus: BookingConfirmation.PENDING,
      },
      data: {
        status: LessonStatus.CANCELLED,
        confirmationStatus: BookingConfirmation.REJECTED,
        cancelledAt: NOW,
        cancellationReason: BOOKING_EXPIRED_REASON,
      },
    });
    expect(notifications.emit).toHaveBeenCalledWith({
      kind: 'practice.rejected',
      organizationId: dueLesson.organizationId,
      actorId: dueLesson.instructorId,
      lessonId: dueLesson.id,
      studentId: dueLesson.studentId,
      instructorId: dueLesson.instructorId,
      scheduledAt: dueLesson.scheduledAt,
      system: true,
    });
    expect(log).toHaveBeenCalledWith(
      'Practice booking requests expired count=1',
    );
  });

  it('does not notify a request that was confirmed before the update', async () => {
    prisma.drivingLesson.findMany.mockResolvedValue([dueLesson]);
    prisma.drivingLesson.updateMany.mockResolvedValue({ count: 0 });

    await expect(job.expireOverdue(NOW)).resolves.toBe(0);
    expect(notifications.emit).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('logs nothing when no request expired', async () => {
    await job.expireOverdue(NOW);

    expect(log).not.toHaveBeenCalled();
  });

  it('runs on bootstrap and then every minute until destroyed', async () => {
    jest.useFakeTimers({ now: NOW });

    job.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(prisma.drivingLesson.findMany).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(60_000);
    expect(prisma.drivingLesson.findMany).toHaveBeenCalledTimes(2);

    job.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(prisma.drivingLesson.findMany).toHaveBeenCalledTimes(2);
  });

  it('logs a failed run and keeps going', async () => {
    jest.useFakeTimers({ now: NOW });
    prisma.drivingLesson.findMany
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValue([]);

    job.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(errorLog).toHaveBeenCalledWith(
      'Failed to expire practice booking requests: connection lost',
      expect.any(String),
    );

    await jest.advanceTimersByTimeAsync(60_000);
    expect(prisma.drivingLesson.findMany).toHaveBeenCalledTimes(2);
  });

  it('skips a tick while the previous run is still going', async () => {
    jest.useFakeTimers({ now: NOW });
    let finish: () => void = () => undefined;
    prisma.drivingLesson.findMany.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([]);
        }),
    );

    job.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(prisma.drivingLesson.findMany).toHaveBeenCalledTimes(1);

    finish();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(prisma.drivingLesson.findMany).toHaveBeenCalledTimes(2);
  });
});
