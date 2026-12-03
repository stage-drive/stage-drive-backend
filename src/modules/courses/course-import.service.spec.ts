import { ForbiddenException } from '@nestjs/common';
import {
  CoursePublicationStatus,
  TheoryTestFormat,
  UserRole,
} from '@prisma/client';
import ExcelJS from 'exceljs';
import { CourseStructureService } from './course-structure.service';
import { CourseImportService } from './course-import.service';
import { CoursesService } from './courses.service';
import { PrismaService } from '../../prisma/prisma.service';
import { TestsService } from '../tests/tests.service';

async function workbook(): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const add = (name: string, rows: (string | number | boolean)[][]) => {
    const sheet = book.addWorksheet(name);
    for (const row of rows) {
      sheet.addRow(row);
    }
  };
  add('Розділи', [
    ['section_id', 'section_title_uk', 'description_uk', 'sort_order'],
    ['SEC_1', 'Розділ', 'Опис', 1],
  ]);
  add('Теми', [
    ['topic_id', 'section_id', 'sort_order'],
    ['TOP_1', 'SEC_1', 1],
  ]);
  add('Уроки', [
    [
      'lesson_id',
      'topic_id',
      'lesson_title_uk',
      'learning_objective_uk',
      'sort_order',
    ],
    ['LES_1', 'TOP_1', 'Знаки', 'Розрізнити знаки', 1],
  ]);
  add('Матеріали', [
    [
      'material_id',
      'lesson_id',
      'material_type',
      'title_uk',
      'content_uk',
      'asset_reference',
      'sort_order',
    ],
    ['MAT_1', 'LES_1', 'TEXT', 'Теорія', 'Текст норми', '', 1],
  ]);
  add('Тести', [
    ['test_id', 'lesson_id', 'title_uk', 'description_uk', 'passing_score'],
    ['TST_1', 'LES_1', 'Тест: Знаки', 'Перевірка', 80],
  ]);
  add('Питання', [
    [
      'question_id',
      'test_id',
      'question_text_uk',
      'question_type',
      'sort_order',
    ],
    ['QST_1', 'TST_1', 'Що означає знак?', 'SINGLE_CHOICE', 1],
  ]);
  add('Варіанти відповідей', [
    ['option_id', 'question_id', 'option_text_uk', 'is_correct', 'sort_order'],
    ['OPT_1', 'QST_1', 'Поступитися', true, 1],
    ['OPT_2', 'QST_1', 'Проїхати', false, 2],
  ]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

function service(overrides?: {
  findMany?: jest.Mock;
  createLesson?: jest.Mock;
}) {
  const courses = {
    create: jest.fn().mockResolvedValue({
      id: 'course-1',
      name: 'ПДР України — повний теоретичний курс',
      publicationStatus: CoursePublicationStatus.DRAFT,
    }),
    changePublication: jest.fn(),
  };
  const structure = {
    createChapter: jest.fn().mockResolvedValue({ id: 'chapter-1' }),
    createLesson:
      overrides?.createLesson ??
      jest.fn().mockResolvedValue({ id: 'lesson-1' }),
    createMaterial: jest.fn().mockResolvedValue({ id: 'material-1' }),
    changeLessonPublication: jest.fn(),
  };
  const tests = {
    createForLesson: jest.fn().mockResolvedValue({ id: 'test-1' }),
    createQuestion: jest.fn().mockResolvedValue({ id: 'question-1' }),
    changePublication: jest.fn(),
  };
  const prisma = {
    theoryTest: {
      findMany: overrides?.findMany ?? jest.fn().mockResolvedValue([]),
    },
    course: { delete: jest.fn().mockResolvedValue({}) },
  };
  const importer = new CourseImportService(
    prisma as unknown as PrismaService,
    courses as unknown as CoursesService,
    structure as unknown as CourseStructureService,
    tests as unknown as TestsService,
  );
  return { importer, courses, structure, tests, prisma };
}

const admin = {
  id: 'admin-1',
  role: UserRole.ADMIN,
  organizationId: 'org-1',
};

describe('CourseImportService', () => {
  it('creates a draft course through the existing services and keeps excel ids out of the payload', async () => {
    const { importer, courses, structure, tests } = service();

    const result = await importer.importWorkbook(
      admin as never,
      await workbook(),
    );

    expect(result).toMatchObject({
      courseId: 'course-1',
      publicationStatus: CoursePublicationStatus.DRAFT,
      chapters: 1,
      lessons: 1,
      materials: 1,
      tests: 1,
      questions: 1,
      options: 2,
    });
    expect(courses.create).toHaveBeenCalledWith(admin, {
      name: 'ПДР України — повний теоретичний курс',
      description: 'Повний теоретичний курс Правил дорожнього руху України.',
    });
    expect(structure.createChapter).toHaveBeenCalledWith(admin, 'course-1', {
      title: 'Розділ',
      description: 'Опис',
    });
    expect(structure.createLesson).toHaveBeenCalledWith(
      admin,
      'course-1',
      'chapter-1',
      { title: 'Знаки', description: 'Розрізнити знаки' },
    );
    expect(structure.createMaterial).toHaveBeenCalledWith(
      admin,
      'course-1',
      'chapter-1',
      'lesson-1',
      { title: 'Теорія', type: 'TEXT', body: 'Текст норми' },
    );
    expect(tests.createForLesson).toHaveBeenCalledWith(
      admin,
      'course-1',
      'chapter-1',
      'lesson-1',
      {
        name: 'Тест: Знаки',
        description: 'Перевірка',
        passingScore: 80,
        format: TheoryTestFormat.SINGLE_CHOICE,
      },
    );
    expect(tests.createQuestion).toHaveBeenCalledWith(admin, 'test-1', {
      text: 'Що означає знак?',
      type: TheoryTestFormat.SINGLE_CHOICE,
      options: [
        { text: 'Поступитися', isCorrect: true },
        { text: 'Проїхати', isCorrect: false },
      ],
    });
    const payload = JSON.stringify(tests.createQuestion.mock.calls);
    expect(payload).not.toContain('QST_1');
    expect(payload).not.toContain('LES_1');
  });

  it('rejects a teacher before creating anything', async () => {
    const { importer, courses } = service();

    await expect(
      importer.importWorkbook(
        { ...admin, role: UserRole.TEACHER } as never,
        await workbook(),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(courses.create).not.toHaveBeenCalled();
  });

  it('deletes the partial course when a later create fails', async () => {
    const { importer, prisma } = service({
      createLesson: jest.fn().mockRejectedValue(new Error('lesson failed')),
    });

    await expect(
      importer.importWorkbook(admin as never, await workbook()),
    ).rejects.toThrow('lesson failed');
    expect(prisma.course.delete).toHaveBeenCalledWith({
      where: { id: 'course-1' },
    });
  });
});
