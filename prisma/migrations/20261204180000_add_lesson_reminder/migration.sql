-- Нагадування за 2 години до заняття.
-- Окрема міграція: нове значення enum не використовується в цьому ж файлі.

ALTER TYPE "NotificationType" ADD VALUE 'LESSON_REMINDER';
