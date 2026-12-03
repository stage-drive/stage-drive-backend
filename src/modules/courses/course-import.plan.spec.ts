import { CourseMaterialType, TheoryTestFormat } from '@prisma/client';
import ExcelJS from 'exceljs';
import {
  buildCourseImportPlan,
  EMPTY_INCORRECT_OPTION_TEXTS,
} from './course-import.plan';
import { CourseWorkbook, readCourseWorkbook } from './course-import.parser';

function table(headers: string[], rows: string[][]) {
  return {
    headers,
    rows: rows.map((row) => {
      const record: Record<string, string> = {};
      headers.forEach((header, index) => {
        record[header] = row[index] ?? '';
      });
      return record;
    }),
  };
}

function workbook(partial: Partial<CourseWorkbook> = {}): CourseWorkbook {
  return {
    sections: table(
      ['section_id', 'section_title_uk', 'description_uk', 'sort_order'],
      [['SEC_1', 'Розділ', 'Опис розділу', '1']],
    ),
    topics: table(
      ['topic_id', 'section_id', 'sort_order'],
      [
        ['TOP_2', 'SEC_1', '2'],
        ['TOP_1', 'SEC_1', '1'],
      ],
    ),
    lessons: table(
      [
        'lesson_id',
        'topic_id',
        'lesson_title_uk',
        'learning_objective_uk',
        'source_pdr_points',
        'sort_order',
      ],
      [
        ['LES_B', 'TOP_2', 'Другий', 'Мета B', '1.2', '1'],
        ['LES_A', 'TOP_1', 'Перший', 'Мета A', '1.1', '2'],
      ],
    ),
    materials: table(
      [
        'material_id',
        'lesson_id',
        'material_type',
        'title_uk',
        'content_uk',
        'asset_reference',
        'sort_order',
      ],
      [
        ['MAT_1', 'LES_A', 'TEXT', 'Теорія', 'Текст норми', '', '1'],
        [
          'MAT_2',
          'LES_A',
          'IMAGE',
          'Схема',
          'Бриф схеми',
          'images/sign.svg',
          '2',
        ],
        [
          'MAT_3',
          'LES_B',
          'LINK',
          'ПДР',
          'https://zakon.rada.gov.ua/laws/show/1306-2001-%D0%BF#Text',
          '',
          '1',
        ],
      ],
    ),
    tests: table(
      ['test_id', 'lesson_id', 'title_uk', 'description_uk', 'passing_score'],
      [
        ['TST_A', 'LES_A', 'Тест: Знаки', 'Перевірка', '80'],
        ['TST_B', 'LES_B', 'Тест: Знаки', 'Перевірка', '80'],
      ],
    ),
    questions: table(
      [
        'question_id',
        'test_id',
        'question_text_uk',
        'question_type',
        'sort_order',
      ],
      [
        ['QST_1', 'TST_A', 'Хто поступається?', 'SINGLE_CHOICE', '1'],
        ['QST_2', 'TST_A', 'Норма діє?', 'TRUE_FALSE', '2'],
        ['QST_3', 'TST_B', 'Що робити?', 'SINGLE_CHOICE', '1'],
      ],
    ),
    options: table(
      [
        'option_id',
        'question_id',
        'option_text_uk',
        'is_correct',
        'sort_order',
      ],
      [
        ['OPT_1', 'QST_1', 'Водій ліворуч', 'TRUE', '1'],
        ['OPT_2', 'QST_1', 'Водій праворуч', 'FALSE', '2'],
        ['OPT_3', 'QST_2', 'Так', 'TRUE', '1'],
        ['OPT_4', 'QST_2', 'Ні', 'FALSE', '2'],
        ['OPT_5', 'QST_3', 'Зупинитися', 'TRUE', '1'],
        ['OPT_6', 'QST_3', '', 'FALSE', '2'],
      ],
    ),
    ...partial,
  };
}

describe('buildCourseImportPlan', () => {
  it('puts lessons into the chapter through the topic map, in topic order', () => {
    const { plan, errors } = buildCourseImportPlan(workbook());

    expect(errors).toEqual([]);
    expect(plan.chapters).toHaveLength(1);
    expect(plan.chapters[0].lessons.map((lesson) => lesson.excelId)).toEqual([
      'LES_A',
      'LES_B',
    ]);
    expect(plan.chapters[0].lessons[0].description).toBe(
      'Мета A\nПункти ПДР: 1.1',
    );
    expect(plan.chapters[0].lessons[0].materials[0]).toMatchObject({
      type: CourseMaterialType.TEXT,
      body: 'Текст норми',
    });
    expect(plan.chapters[0].lessons[0].materials[1]).toMatchObject({
      type: CourseMaterialType.IMAGE,
      uploadPath: 'images/sign.svg',
      fallbackText: 'Бриф схеми',
    });
  });

  it('turns TRUE/FALSE into booleans and suffixes a duplicate test name with the lesson id', () => {
    const { plan, errors } = buildCourseImportPlan(workbook());

    expect(errors).toEqual([]);
    const first = plan.chapters[0].lessons[0].test;
    const second = plan.chapters[0].lessons[1].test;
    expect(first?.name).toBe('Тест: Знаки');
    expect(second?.name).toBe('Тест: Знаки (LES_B)');
    expect(first?.questions[1].options).toEqual([
      { text: 'Так', isCorrect: true },
      { text: 'Ні', isCorrect: false },
    ]);
    expect(first?.questions[1].type).toBe(TheoryTestFormat.TRUE_FALSE);
    expect(second?.questions[0].options).toEqual([
      { text: 'Зупинитися', isCorrect: true },
      { text: EMPTY_INCORRECT_OPTION_TEXTS[0], isCorrect: false },
    ]);
    expect(plan.warnings.some((warning) => warning.includes('порожніх'))).toBe(
      true,
    );
  });

  it('rejects a workbook without the questions sheet columns', () => {
    const source = workbook();
    source.questions = table(['question_id'], [['QST_1']]);

    const { errors } = buildCourseImportPlan(source);

    expect(errors[0].message).toContain('Питання');
  });
});

describe('readCourseWorkbook', () => {
  it('reads boolean cells and multiline text', async () => {
    const book = new ExcelJS.Workbook();
    for (const name of [
      'Розділи',
      'Теми',
      'Уроки',
      'Матеріали',
      'Тести',
      'Питання',
    ]) {
      book.addWorksheet(name).addRow(['id']);
    }
    const sheet = book.addWorksheet('Варіанти відповідей');
    sheet.addRow([
      'option_id',
      'question_id',
      'option_text_uk',
      'is_correct',
      'sort_order',
    ]);
    sheet.addRow(['OPT_1', 'QST_1', 'Так\nі ще', true, 1]);
    const file = Buffer.from(await book.xlsx.writeBuffer());

    const parsed = await readCourseWorkbook(file);

    expect(parsed.options.rows[0]).toMatchObject({
      option_id: 'OPT_1',
      option_text_uk: 'Так\nі ще',
      is_correct: 'TRUE',
      sort_order: '1',
    });
  });
});
