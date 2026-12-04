import { NotificationType, PaymentStatus } from '@prisma/client';

/** Погоджена бізнес-подія, з якої треба створити сповіщення. */
export type NotificationEvent =
  | ScheduleEvent
  | PracticeEvent
  | PracticeOutcomeEvent
  | TestPublishedEvent
  | TestResultEvent
  | PaymentEvent
  | LessonReminderEvent
  | SystemCriticalEvent;

type ScheduleEvent = {
  kind: 'schedule.created' | 'schedule.rescheduled' | 'schedule.cancelled';
  organizationId: string;
  actorId: string;
  lessonId: string;
  groupId: string;
  topic: string;
  scheduledAt: Date;
};

/**
 * Бронювання студента лишається PENDING, поки його не підтвердять.
 * Тому «заплановано» в момент book не шлеться:
 * booked — інструктор і ADMIN (запит чекає підтвердження);
 * confirmed — студент;
 * rejected — студент і ADMIN.
 * assigned — інший випадок: ADMIN створив уже підтверджене заняття,
 * тож студент і інструктор дізнаються одразу.
 */
type PracticeEvent = {
  kind:
    | 'practice.booked'
    | 'practice.assigned'
    | 'practice.confirmed'
    | 'practice.rejected'
    | 'practice.cancelled'
    | 'practice.rescheduled';
  organizationId: string;
  actorId: string;
  lessonId: string;
  studentId: string;
  instructorId: string;
  scheduledAt: Date;
  /** Перенесення студентом знову чекає підтвердження інструктора. */
  awaitingConfirmation?: boolean;
  /** Автора-користувача немає (прострочення запиту). actorId тоді лише для журналу. */
  system?: boolean;
};

export function isSystemNotification(event: NotificationEvent): boolean {
  return 'system' in event && event.system === true;
}

/**
 * In-app за 2 години до початку. Теорія — викладач і студенти групи.
 * Практика — студент і інструктор підтвердженого заняття.
 * system: автора немає, нікого не виключаємо. Перенесення міняє час у ключі.
 */
type LessonReminderEvent = {
  kind: 'lesson.reminder';
  organizationId: string;
  /** Лише для журналу. */
  actorId: string;
  system: true;
  lessonId: string;
  scheduledAt: Date;
} & (
  | { lessonType: 'THEORY'; groupId: string; topic: string }
  | { lessonType: 'PRACTICE'; studentId: string; instructorId: string }
);

type PracticeOutcomeEvent = {
  kind: 'practice.outcome';
  organizationId: string;
  actorId: string;
  lessonId: string;
  studentId: string;
  scheduledAt: Date;
  outcome: 'COMPLETED' | 'NO_SHOW';
};

type TestPublishedEvent = {
  kind: 'test.published';
  organizationId: string;
  actorId: string;
  testId: string;
  courseId: string;
  name: string;
  /** Момент цієї публікації. Повтор того самого запиту не створює другого сповіщення, нова публікація — створює. */
  publishedAt: Date;
};

type TestResultEvent = {
  kind: 'test.result';
  organizationId: string;
  actorId: string;
  studentId: string;
  attemptId: string;
  testId: string;
  passed: boolean;
  correctCount: number;
  totalQuestions: number;
};

/**
 * Аварія поза звичайним workflow розкладу, практики, тестів і оплат.
 * Скасування, перенесення і підтвердження лишаються своїми типами.
 * Зараз виробника немає: «не можу провести» — це cancel з reason,
 * масового скасування дня немає, зняття курсу не зриває доступ після старту.
 * studentIds — постраждалі студенти. notifyStaff додає OWNER і ADMIN.
 * Окремої сутності немає: переходу з картки не буде.
 */
type SystemCriticalEvent = {
  kind: 'system.critical';
  organizationId: string;
  actorId: string;
  /** Стабільний ключ події без префікса `system:`. */
  dedupeKey: string;
  text: string;
  studentIds: string[];
  /** OWNER і ADMIN цієї автошколи. Автор серед них копію не отримує. */
  notifyStaff: boolean;
  /** Немає користувача-автора. Тоді actorId лише для журналу і нікого не виключаємо. */
  system?: boolean;
};

type PaymentEvent = {
  kind: 'payment.recorded' | 'payment.status_changed';
  organizationId: string;
  actorId: string;
  paymentId: string;
  studentId: string;
  status: PaymentStatus;
  purpose: string;
  amount: string;
  currency: string;
};

const TEXT_MAX = 500;

/** Місцевий час автошколи в тексті сповіщення. */
export function formatNotificationWhen(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('uk-UA', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** Один пробіл і межа колонки text. */
export function clipNotificationText(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > TEXT_MAX ? clean.slice(0, TEXT_MAX) : clean;
}

export function quoteLabel(value: string): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > 0 ? clean : '—';
}

/**
 * Після збереженого in-app для цих подій ще йде лист.
 * «Інструктор не може провести» — це practice.cancelled: лист той самий,
 * текст in-app уже інший. Запрошення сюди не входить.
 * Нагадування, бронювання, відхилення, тести й оплати — лише in-app.
 */
export const NOTIFICATION_EMAIL_KINDS = [
  'practice.cancelled',
  'practice.confirmed',
  'practice.rescheduled',
  'schedule.rescheduled',
  'schedule.cancelled',
  'system.critical',
] as const;

export function notificationSendsEmail(
  kind: NotificationEvent['kind'],
): boolean {
  return (NOTIFICATION_EMAIL_KINDS as readonly string[]).includes(kind);
}

/** Тема листа не містить тексту користувача. */
export function notificationEmailSubject(type: NotificationType): string {
  switch (type) {
    case NotificationType.PRACTICE_CANCELLED:
      return 'Практичне заняття скасовано';
    case NotificationType.PRACTICE_CONFIRMED:
      return 'Практичне заняття підтверджено';
    case NotificationType.PRACTICE_RESCHEDULED:
      return 'Практичне заняття перенесено';
    case NotificationType.SCHEDULE_RESCHEDULED:
      return 'Теоретичне заняття перенесено';
    case NotificationType.SCHEDULE_CANCELLED:
      return 'Теоретичне заняття скасовано';
    case NotificationType.SYSTEM_CRITICAL:
      return 'Важливе системне сповіщення';
    default:
      return 'Сповіщення';
  }
}

export function escapeNotificationHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
