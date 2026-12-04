-- Критичне системне сповіщення.
-- Окрема міграція: нове значення enum не використовується в цьому ж файлі.

ALTER TYPE "NotificationType" ADD VALUE 'SYSTEM_CRITICAL';
