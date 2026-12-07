import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  NotificationEntityType,
  NotificationReadStatus,
  NotificationType,
} from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_PAGE = 10_000;
const MAX_LIMIT = 100;
const MAX_DELETE_IDS = 100;

function optionalInteger({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  return typeof value === 'number' ? value : Number(value);
}

export class ListNotificationsQueryDto {
  @ApiPropertyOptional({
    enum: NotificationReadStatus,
    description: 'Лише непрочитані або лише прочитані. Без фільтра — усі свої.',
    example: NotificationReadStatus.UNREAD,
  })
  @IsOptional()
  @IsEnum(NotificationReadStatus, {
    message: 'readStatus має бути UNREAD або READ.',
  })
  readStatus?: NotificationReadStatus;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_PAGE,
    default: DEFAULT_PAGE,
    example: DEFAULT_PAGE,
  })
  @Transform(optionalInteger)
  @IsOptional()
  @IsInt({ message: 'page має бути цілим числом.' })
  @Min(1, { message: 'page має бути не менше 1.' })
  @Max(MAX_PAGE, { message: 'page занадто великий.' })
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_LIMIT,
    default: DEFAULT_LIMIT,
    example: DEFAULT_LIMIT,
  })
  @Transform(optionalInteger)
  @IsOptional()
  @IsInt({ message: 'limit має бути цілим числом.' })
  @Min(1, { message: 'limit має бути не менше 1.' })
  @Max(MAX_LIMIT, { message: 'limit має бути не більше 100.' })
  limit?: number;
}

export class NotificationEntityDto {
  @ApiProperty({
    enum: NotificationEntityType,
    description:
      'THEORY_LESSON — заняття розкладу, PRACTICE_LESSON — практичне, TEST — тест, TEST_ATTEMPT — спроба, PAYMENT — оплата.',
    example: NotificationEntityType.THEORY_LESSON,
  })
  type: NotificationEntityType;

  @ApiProperty({
    format: 'uuid',
    description: 'Ідентифікатор пов’язаної сутності в автошколі отримувача.',
  })
  id: string;
}

export class NotificationDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: NotificationType })
  type: NotificationType;

  @ApiProperty({
    description: 'Текст сповіщення для отримувача.',
    example: 'Заплановано теоретичне заняття «ПДР» на 26.11.2026, 10:00.',
  })
  text: string;

  @ApiProperty({ enum: NotificationReadStatus })
  readStatus: NotificationReadStatus;

  @ApiProperty({ format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ format: 'date-time', nullable: true })
  readAt: Date | null;

  @ApiProperty({
    type: NotificationEntityDto,
    nullable: true,
    description:
      'Куди веде сповіщення. null — подія не прив’язана до сутності. Наявність посилання не замінює перевірку доступу: її робить GET /notifications/{id}/target.',
  })
  entity: NotificationEntityDto | null;
}

export class NotificationStatusDto extends NotificationDto {
  @ApiProperty({
    description:
      'Непрочитані цього користувача після зміни статусу. Індикатор можна оновити без окремого запиту.',
    example: 1,
  })
  unreadCount: number;
}

export class MarkAllNotificationsReadDto {
  @ApiProperty({
    description: 'Скільки непрочитаних сповіщень щойно позначено прочитаними.',
    example: 3,
  })
  updated: number;

  @ApiProperty({
    description:
      'Непрочитані цього користувача після зміни. Зазвичай 0, якщо за цей час не з’явилося нове сповіщення.',
    example: 0,
  })
  unreadCount: number;
}

export class NotificationPaginationDto {
  @ApiProperty({ example: 1 })
  page: number;

  @ApiProperty({ example: 20 })
  limit: number;

  @ApiProperty({ example: 1 })
  total: number;

  @ApiProperty({ example: 1 })
  totalPages: number;
}

export class NotificationListDto {
  @ApiProperty({ type: [NotificationDto] })
  items: NotificationDto[];

  @ApiProperty({ type: NotificationPaginationDto })
  pagination: NotificationPaginationDto;

  @ApiProperty({
    description:
      'Усі непрочитані цього користувача, незалежно від фільтра readStatus і сторінки. Порожній список разом із 0 — порожній dropdown і Notification Center, не помилка.',
    example: 2,
  })
  unreadCount: number;
}

export class DeleteNotificationsDto {
  @ApiProperty({
    type: [String],
    format: 'uuid',
    maxItems: MAX_DELETE_IDS,
    description:
      'Сповіщення поточного користувача, які треба видалити. Чужі id ігноруються.',
    example: ['3f1c2d4e-5a6b-4789-8c0d-1e2f3a4b5c6d'],
  })
  @IsUUID('4', { each: true, message: 'Кожен id має бути UUID.' })
  @ArrayUnique({ message: 'ids не має повторюватися.' })
  @ArrayMaxSize(MAX_DELETE_IDS, {
    message: `ids має містити не більше ${MAX_DELETE_IDS} елементів.`,
  })
  @ArrayNotEmpty({ message: 'Передайте хоча б один id.' })
  @IsArray({ message: 'ids має бути масивом.' })
  ids: string[];
}

export class DeleteNotificationsResultDto {
  @ApiProperty({
    description: 'Скільки своїх сповіщень щойно видалено.',
    example: 1,
  })
  deleted: number;

  @ApiProperty({
    description:
      'Непрочитані цього користувача після видалення. Якщо прибрали непрочитане, лічильник уже менший.',
    example: 1,
  })
  unreadCount: number;
}

export class UnreadNotificationCountDto {
  @ApiProperty({
    description: 'Кількість непрочитаних сповіщень поточного користувача.',
    example: 2,
  })
  count: number;
}
