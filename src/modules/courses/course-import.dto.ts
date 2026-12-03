import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CoursePublicationStatus } from '@prisma/client';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import {
  COURSE_DESCRIPTION_MAX_LENGTH,
  COURSE_NAME_MAX_LENGTH,
} from './courses.dto';

export const COURSE_IMPORT_MAX_BYTES = 20 * 1024 * 1024;
export const COURSE_IMPORT_TOO_LARGE_MESSAGE =
  'Файл завеликий. Максимальний розмір книги — 20 МБ.';

/** Поля multipart разом із файлом `file`. imagesDir — каталог на сервері. */
export class ImportCourseRequestDto {
  @ApiPropertyOptional({
    maxLength: COURSE_NAME_MAX_LENGTH,
    example: 'ПДР України — повний теоретичний курс',
    description:
      'Назва курсу. Якщо не передати — «ПДР України — повний теоретичний курс».',
  })
  @IsOptional()
  @IsString({ message: 'name має бути рядком.' })
  @MaxLength(COURSE_NAME_MAX_LENGTH)
  name?: string;

  @ApiPropertyOptional({
    maxLength: COURSE_DESCRIPTION_MAX_LENGTH,
    description: 'Порожній рядок зберігається як null.',
  })
  @IsOptional()
  @IsString({ message: 'description має бути рядком.' })
  @MaxLength(COURSE_DESCRIPTION_MAX_LENGTH)
  description?: string;

  @ApiPropertyOptional({
    example: 'false',
    description:
      'true публікує спочатку тести, потім уроки, потім курс. За замовчуванням курс лишається DRAFT.',
  })
  @IsOptional()
  @IsString({ message: 'publish має бути рядком.' })
  publish?: string;

  @ApiPropertyOptional({
    description:
      'Каталог на сервері, де лежать файли images/.... JPEG, PNG, WEBP і GIF копіюються в /uploads/materials. SVG лишається попередженням.',
  })
  @IsOptional()
  @IsString({ message: 'imagesDir має бути рядком.' })
  imagesDir?: string;
}

export class CourseImportResultDto {
  @ApiProperty()
  courseId: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: CoursePublicationStatus })
  publicationStatus: CoursePublicationStatus;

  @ApiProperty()
  chapters: number;

  @ApiProperty()
  lessons: number;

  @ApiProperty()
  materials: number;

  @ApiProperty()
  tests: number;

  @ApiProperty()
  questions: number;

  @ApiProperty()
  options: number;

  @ApiProperty({ type: [String] })
  warnings: string[];
}
