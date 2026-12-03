import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  CourseMaterialType,
  CoursePublicationStatus,
  CourseLessonPublicationStatus,
  TheoryTestFormat,
  TheoryTestPublicationStatus,
  User,
  UserRole,
} from '@prisma/client';
import { existsSync, statSync } from 'fs';
import { unlink } from 'fs/promises';
import {
  FieldError,
  fieldBadRequest,
} from '../../common/validation/field-error';
import { PrismaService } from '../../prisma/prisma.service';
import { UpdateLessonPublicationDto } from './course-structure.dto';
import { CourseStructureService } from './course-structure.service';
import { CourseImportResultDto } from './course-import.dto';
import { storeRasterMaterial } from './course-import.files';
import { readCourseWorkbook } from './course-import.parser';
import {
  CourseImportPlan,
  ImportMaterial,
  buildCourseImportPlan,
} from './course-import.plan';
import { CoursesService } from './courses.service';
import { UpdateTestPublicationDto } from '../tests/tests.dto';
import { TestsService } from '../tests/tests.service';

export const COURSE_IMPORT_ROLES = [UserRole.ADMIN] as const;

export type CourseImportOptions = {
  name?: string;
  description?: string | null;
  imagesDir?: string;
  publish?: boolean;
};

type CreatedLesson = {
  id: string;
  chapterId: string;
  title: string;
  testId: string | null;
  testName: string | null;
};

function errorText(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (typeof response === 'string') {
      return response;
    }
    if (response && typeof response === 'object') {
      const body = response as {
        message?: unknown;
        errors?: { message?: string }[];
      };
      if (body.errors?.length) {
        return body.errors
          .map((item) => item.message)
          .filter((message): message is string => Boolean(message))
          .join('; ');
      }
      if (typeof body.message === 'string') {
        return body.message;
      }
      if (Array.isArray(body.message)) {
        return body.message.join('; ');
      }
    }
  }
  return error instanceof Error ? error.message : 'невідома помилка';
}

@Injectable()
export class CourseImportService {
  private readonly logger = new Logger(CourseImportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
    private readonly structure: CourseStructureService,
    private readonly tests: TestsService,
  ) {}

  /**
   * Створює курс-чернетку з книги Excel через ті самі create-методи, що й API.
   * Порядок: курс → розділи → уроки → матеріали → тести → питання з варіантами.
   * Excel ID (SEC_, LES_, …) тримаються лише в пам’яті, у колонки бази не пишуться.
   * Публікація — лише з publish=true, і теж у порядку тест → урок → курс.
   */
  async importWorkbook(
    actor: User,
    file: Buffer,
    options: CourseImportOptions = {},
  ): Promise<CourseImportResultDto> {
    if (!(COURSE_IMPORT_ROLES as readonly UserRole[]).includes(actor.role)) {
      throw new ForbiddenException('Insufficient permissions');
    }
    if (!file?.length) {
      throw fieldBadRequest('file', 'Додайте файл .xlsx.');
    }
    const imagesDir = this.resolveImagesDir(options.imagesDir);
    const workbook = await readCourseWorkbook(file);
    const existing = await this.prisma.theoryTest.findMany({
      where: {
        organizationId: actor.organizationId,
        publicationStatus: { not: TheoryTestPublicationStatus.ARCHIVED },
      },
      select: { name: true },
    });
    const { plan, errors } = buildCourseImportPlan(workbook, {
      name: options.name,
      description: options.description,
      takenTestNames: new Set(existing.map((test) => test.name)),
    });
    if (errors.length > 0) {
      throw new BadRequestException({ statusCode: 400, errors });
    }

    return this.writePlan(actor, plan, imagesDir, options.publish === true);
  }

  private resolveImagesDir(imagesDir: string | undefined): string | undefined {
    if (!imagesDir?.trim()) {
      return undefined;
    }
    const directory = imagesDir.trim();
    if (!existsSync(directory) || !statSync(directory).isDirectory()) {
      throw fieldBadRequest('imagesDir', 'Каталог зображень не знайдено.');
    }
    return directory;
  }

  private async writePlan(
    actor: User,
    plan: CourseImportPlan,
    imagesDir: string | undefined,
    publish: boolean,
  ): Promise<CourseImportResultDto> {
    const uploaded: string[] = [];
    const warnings = [...plan.warnings];
    let courseId: string | undefined;
    let removed = false;
    const counts = {
      chapters: 0,
      lessons: 0,
      materials: 0,
      tests: 0,
      questions: 0,
      options: 0,
    };
    let missingImages = 0;

    try {
      const course = await this.courses.create(actor, {
        name: plan.name,
        description: plan.description,
      });
      courseId = course.id;
      const createdLessons: CreatedLesson[] = [];

      const chapterIds: string[] = [];
      for (const chapter of plan.chapters) {
        const created = await this.structure.createChapter(actor, course.id, {
          title: chapter.title,
          description: chapter.description,
        });
        chapterIds.push(created.id);
        counts.chapters += 1;
      }
      this.logger.log(
        `Import chapters ready courseId=${course.id} count=${counts.chapters}`,
      );

      const lessonRefs: CreatedLesson[] = [];
      plan.chapters.forEach((chapter, chapterIndex) => {
        for (const lesson of chapter.lessons) {
          lessonRefs.push({
            id: '',
            chapterId: chapterIds[chapterIndex],
            title: lesson.title,
            testId: null,
            testName: lesson.test?.name ?? null,
          });
        }
      });

      let lessonCursor = 0;
      for (const chapter of plan.chapters) {
        for (const lesson of chapter.lessons) {
          const ref = lessonRefs[lessonCursor];
          lessonCursor += 1;
          const created = await this.structure.createLesson(
            actor,
            course.id,
            ref.chapterId,
            { title: lesson.title, description: lesson.description },
          );
          ref.id = created.id;
          counts.lessons += 1;
          createdLessons.push(ref);
        }
      }
      this.logger.log(
        `Import lessons ready courseId=${course.id} count=${counts.lessons}`,
      );

      lessonCursor = 0;
      for (const chapter of plan.chapters) {
        for (const lesson of chapter.lessons) {
          const ref = lessonRefs[lessonCursor];
          lessonCursor += 1;
          for (const material of lesson.materials) {
            const payload = await this.resolveMaterial(
              material,
              imagesDir,
              actor.id,
              uploaded,
            );
            if (!payload) {
              missingImages += 1;
              continue;
            }
            await this.structure.createMaterial(
              actor,
              course.id,
              ref.chapterId,
              ref.id,
              payload,
            );
            counts.materials += 1;
          }
        }
      }
      this.logger.log(
        `Import materials ready courseId=${course.id} count=${counts.materials}`,
      );

      lessonCursor = 0;
      for (const chapter of plan.chapters) {
        for (const lesson of chapter.lessons) {
          const ref = lessonRefs[lessonCursor];
          lessonCursor += 1;
          if (!lesson.test) {
            continue;
          }
          const created = await this.tests.createForLesson(
            actor,
            course.id,
            ref.chapterId,
            ref.id,
            {
              name: lesson.test.name,
              description: lesson.test.description,
              passingScore: lesson.test.passingScore,
              format: TheoryTestFormat.SINGLE_CHOICE,
            },
          );
          ref.testId = created.id;
          counts.tests += 1;
        }
      }
      this.logger.log(
        `Import tests ready courseId=${course.id} count=${counts.tests}`,
      );

      lessonCursor = 0;
      for (const chapter of plan.chapters) {
        for (const lesson of chapter.lessons) {
          const ref = lessonRefs[lessonCursor];
          lessonCursor += 1;
          if (!lesson.test || !ref.testId) {
            continue;
          }
          for (const question of lesson.test.questions) {
            await this.tests.createQuestion(actor, ref.testId, {
              text: question.text,
              type: question.type,
              options: question.options,
            });
            counts.questions += 1;
            counts.options += question.options.length;
          }
        }
      }

      if (missingImages > 0) {
        warnings.push(
          `${missingImages} матеріалів із локальним зображенням пропущено: файл не знайдено або це не JPEG, PNG, WEBP чи GIF.`,
        );
      }

      let publicationStatus = course.publicationStatus;
      if (publish) {
        publicationStatus = await this.publishImported(
          actor,
          course.id,
          createdLessons,
          warnings,
        );
      }

      this.logger.log(
        `Course imported courseId=${course.id} chapters=${counts.chapters} lessons=${counts.lessons} materials=${counts.materials} tests=${counts.tests} questions=${counts.questions} organizationId=${actor.organizationId} actorId=${actor.id}`,
      );
      return {
        courseId: course.id,
        name: course.name,
        publicationStatus,
        ...counts,
        warnings,
      };
    } catch (error) {
      await Promise.all(
        uploaded.map((path) => unlink(path).catch(() => undefined)),
      );
      if (courseId) {
        try {
          await this.prisma.course.delete({ where: { id: courseId } });
          removed = true;
        } catch (deleteError) {
          this.logger.error(
            `Failed to remove partial course ${courseId}: ${errorText(deleteError)}`,
          );
        }
      }
      if (courseId && !removed) {
        throw new BadRequestException({
          statusCode: 400,
          errors: [
            {
              field: 'file',
              message: `Імпорт зупинився, курс ${courseId} лишився в базі. ${errorText(error)}`,
            },
          ] satisfies FieldError[],
        });
      }
      throw error;
    }
  }

  private async resolveMaterial(
    material: ImportMaterial,
    imagesDir: string | undefined,
    actorId: string,
    uploaded: string[],
  ): Promise<{
    title: string;
    type: CourseMaterialType;
    body: string | null;
  } | null> {
    if (!material.uploadPath) {
      return {
        title: material.title,
        type: material.type,
        body: material.body,
      };
    }
    if (imagesDir) {
      const stored = await storeRasterMaterial(
        imagesDir,
        material.uploadPath,
        actorId,
      );
      if (stored) {
        uploaded.push(stored.diskPath);
        return {
          title: material.title,
          type: CourseMaterialType.IMAGE,
          body: stored.url,
        };
      }
    }
    if (material.fallbackText) {
      return {
        title: material.title,
        type: CourseMaterialType.TEXT,
        body: material.fallbackText,
      };
    }
    return null;
  }

  /** Тест → урок → курс. Невдалий тест лишає урок і курс чернетками. */
  private async publishImported(
    actor: User,
    courseId: string,
    lessons: CreatedLesson[],
    warnings: string[],
  ): Promise<CoursePublicationStatus> {
    const publishedLessons: CreatedLesson[] = [];
    for (const lesson of lessons) {
      if (!lesson.testId) {
        warnings.push(
          `Урок «${lesson.title}» лишився чернеткою: немає тесту для публікації.`,
        );
        continue;
      }
      try {
        const payload: UpdateTestPublicationDto = {
          publicationStatus: TheoryTestPublicationStatus.PUBLISHED,
        };
        await this.tests.changePublication(actor, lesson.testId, payload);
      } catch (error) {
        warnings.push(
          `Тест «${lesson.testName ?? lesson.title}» лишився чернеткою: ${errorText(error)}`,
        );
        continue;
      }
      try {
        const payload: UpdateLessonPublicationDto = {
          publicationStatus: CourseLessonPublicationStatus.PUBLISHED,
        };
        await this.structure.changeLessonPublication(
          actor,
          courseId,
          lesson.chapterId,
          lesson.id,
          payload,
        );
        publishedLessons.push(lesson);
      } catch (error) {
        warnings.push(
          `Урок «${lesson.title}» лишився чернеткою: ${errorText(error)}`,
        );
      }
    }

    if (publishedLessons.length !== lessons.length) {
      warnings.push('Курс лишився чернеткою: опубліковано не всі уроки.');
      return CoursePublicationStatus.DRAFT;
    }

    try {
      const saved = await this.courses.changePublication(actor, courseId, {
        publicationStatus: CoursePublicationStatus.PUBLISHED,
      });
      return saved.publicationStatus;
    } catch (error) {
      warnings.push(`Курс лишився чернеткою: ${errorText(error)}`);
      return CoursePublicationStatus.DRAFT;
    }
  }
}

export function parsePublishFlag(value: unknown): boolean {
  return value === true || value === 'true' || value === '1';
}
