import { CourseMaterialType, TheoryTestFormat } from '@prisma/client';
import { isURL } from 'class-validator';
import { UNSAFE_TEXT_MESSAGE } from '../../common/validators/plain-text.decorator';
import { FieldError } from '../../common/validation/field-error';
import {
  MATERIAL_BODY_MAX_LENGTH,
  MATERIAL_URL_MAX_LENGTH,
  STRUCTURE_TITLE_MAX_LENGTH,
} from './course-structure.dto';
import { SheetTable, CourseWorkbook } from './course-import.parser';
import {
  COURSE_DESCRIPTION_MAX_LENGTH,
  COURSE_NAME_MAX_LENGTH,
} from './courses.dto';
import { questionRuleErrors } from '../tests/tests.rules';
import {
  OPTION_TEXT_MAX_LENGTH,
  PASSING_SCORE_MAX,
  PASSING_SCORE_MIN,
  QUESTION_TEXT_MAX_LENGTH,
  TEST_NAME_MAX_LENGTH,
} from '../tests/tests.dto';

export const DEFAULT_COURSE_NAME = 'ПДР України — повний теоретичний курс';
export const DEFAULT_COURSE_DESCRIPTION =
  'Повний теоретичний курс Правил дорожнього руху України.';

const MATERIAL_TYPES = new Set<string>(Object.values(CourseMaterialType));
const QUESTION_TYPES = new Set<string>(Object.values(TheoryTestFormat));
const RASTER_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

/** Ті самі неправильні відповіді, які пакет уже ставить в інших питаннях уроку. */
export const EMPTY_INCORRECT_OPTION_TEXTS = [
  'Це рекомендація, яку можна не виконувати за відсутності поліції',
  'Норма стосується лише вантажного транспорту категорії C',
  'Пункт скасовується, якщо на дорозі є інші ТЗ',
];
const ERROR_LIMIT = 30;

export type ImportMaterial = {
  title: string;
  type: CourseMaterialType;
  body: string | null;
  /** Локальний raster-файл. Сервіс копіює його в /uploads/materials. */
  uploadPath?: string;
  fallbackText?: string | null;
};

export type ImportOption = {
  text: string;
  isCorrect: boolean;
};

export type ImportQuestion = {
  text: string;
  type: TheoryTestFormat;
  options: ImportOption[];
};

export type ImportTest = {
  name: string;
  description: string | null;
  passingScore: number;
  questions: ImportQuestion[];
};

export type ImportLesson = {
  excelId: string;
  title: string;
  description: string | null;
  materials: ImportMaterial[];
  test: ImportTest | null;
};

export type ImportChapter = {
  title: string;
  description: string | null;
  lessons: ImportLesson[];
};

export type CourseImportPlan = {
  name: string;
  description: string | null;
  chapters: ImportChapter[];
  warnings: string[];
};

export type CourseImportDraft = {
  name?: string;
  description?: string | null;
  takenTestNames?: Set<string>;
};

type Row = Record<string, string>;

function pushError(errors: FieldError[], field: string, message: string): void {
  if (errors.length < ERROR_LIMIT) {
    errors.push({ field, message });
    return;
  }
  if (errors.length === ERROR_LIMIT) {
    errors.push({
      field: 'file',
      message: 'Є ще помилки. Виправіть показані й повторіть імпорт.',
    });
  }
}

function missingColumns(table: SheetTable, columns: string[]): string[] {
  const headers = new Set(table.headers);
  return columns.filter((column) => !headers.has(column));
}

function parseOrder(value: string): number | null {
  if (!/^\d+$/.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return parsed >= 1 ? parsed : null;
}

function sortedBy(rows: Row[], idKey: string): Row[] {
  return [...rows].sort((left, right) => {
    const order =
      (parseOrder(left.sort_order) ?? 0) - (parseOrder(right.sort_order) ?? 0);
    if (order !== 0) {
      return order;
    }
    return (left[idKey] ?? '').localeCompare(right[idKey] ?? '', 'uk');
  });
}

function groupBy(rows: Row[], key: string): Map<string, Row[]> {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const id = row[key] ?? '';
    const list = grouped.get(id);
    if (list) {
      list.push(row);
    } else {
      grouped.set(id, [row]);
    }
  }
  return grouped;
}

function plain(value: string): boolean {
  return !/[<>]/.test(value);
}

function extensionOf(reference: string): string {
  const base = reference.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot).toLowerCase() : '';
}

function isHttpUrl(value: string): boolean {
  return (
    value.length <= MATERIAL_URL_MAX_LENGTH &&
    isURL(value, { protocols: ['http', 'https'], require_protocol: true })
  );
}

function parseCorrectFlag(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false;
  }
  return null;
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max).trimEnd();
}

/** Унікальна в організації назва. Суфікс lesson_id лише коли ім’я вже зайняте. */
export function allocateTestName(
  name: string,
  lessonExcelId: string,
  used: Set<string>,
): string {
  const key = (value: string) => value.toLowerCase();
  if (!used.has(key(name))) {
    used.add(key(name));
    return name;
  }
  const suffix = ` (${lessonExcelId})`;
  let candidate = `${clip(name, TEST_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
  let attempt = 2;
  while (used.has(key(candidate)) && attempt < 100) {
    const extra = ` #${attempt}`;
    candidate = `${clip(name, TEST_NAME_MAX_LENGTH - suffix.length - extra.length)}${suffix}${extra}`;
    attempt += 1;
  }
  used.add(key(candidate));
  return candidate;
}

function assertColumns(
  errors: FieldError[],
  sheet: string,
  table: SheetTable,
  columns: string[],
): boolean {
  const missing = missingColumns(table, columns);
  if (missing.length === 0) {
    return true;
  }
  pushError(
    errors,
    'file',
    `Аркуш «${sheet}»: немає колонок ${missing.join(', ')}.`,
  );
  return false;
}

function assertUnique(
  errors: FieldError[],
  sheet: string,
  rows: Row[],
  idKey: string,
): void {
  const seen = new Set<string>();
  for (const row of rows) {
    const id = row[idKey] ?? '';
    if (!id) {
      pushError(errors, idKey, `Аркуш «${sheet}»: порожній ${idKey}.`);
      continue;
    }
    if (seen.has(id)) {
      pushError(errors, id, `Аркуш «${sheet}»: повтор ${id}.`);
    }
    seen.add(id);
  }
}

function textField(
  errors: FieldError[],
  field: string,
  value: string,
  max: number,
  required: boolean,
): string | null {
  if (!value) {
    if (required) {
      pushError(errors, field, "Заповніть обов'язкове поле.");
    }
    return null;
  }
  if (!plain(value)) {
    pushError(errors, field, UNSAFE_TEXT_MESSAGE);
    return null;
  }
  if (value.length > max) {
    pushError(errors, field, `Значення довше за ${max} символів.`);
    return null;
  }
  return value;
}

function lessonDescription(row: Row): string | null {
  const objective = row.learning_objective_uk ?? '';
  const points = row.source_pdr_points ?? '';
  const parts = [objective, points ? `Пункти ПДР: ${points}` : ''].filter(
    (part) => part !== '',
  );
  return parts.length > 0 ? parts.join('\n') : null;
}

export function buildCourseImportPlan(
  workbook: CourseWorkbook,
  draft: CourseImportDraft = {},
): { plan: CourseImportPlan; errors: FieldError[] } {
  const errors: FieldError[] = [];
  const warnings: string[] = [];
  const columnsOk =
    assertColumns(errors, 'Розділи', workbook.sections, [
      'section_id',
      'section_title_uk',
      'sort_order',
    ]) &&
    assertColumns(errors, 'Теми', workbook.topics, [
      'topic_id',
      'section_id',
      'sort_order',
    ]) &&
    assertColumns(errors, 'Уроки', workbook.lessons, [
      'lesson_id',
      'topic_id',
      'lesson_title_uk',
      'sort_order',
    ]) &&
    assertColumns(errors, 'Матеріали', workbook.materials, [
      'material_id',
      'lesson_id',
      'material_type',
      'title_uk',
      'sort_order',
    ]) &&
    assertColumns(errors, 'Тести', workbook.tests, [
      'test_id',
      'lesson_id',
      'title_uk',
      'passing_score',
    ]) &&
    assertColumns(errors, 'Питання', workbook.questions, [
      'question_id',
      'test_id',
      'question_text_uk',
      'question_type',
      'sort_order',
    ]) &&
    assertColumns(errors, 'Варіанти відповідей', workbook.options, [
      'option_id',
      'question_id',
      'option_text_uk',
      'is_correct',
      'sort_order',
    ]);

  const name =
    textField(
      errors,
      'name',
      (draft.name ?? DEFAULT_COURSE_NAME).trim(),
      COURSE_NAME_MAX_LENGTH,
      true,
    ) ?? DEFAULT_COURSE_NAME;
  const descriptionInput =
    draft.description === undefined
      ? DEFAULT_COURSE_DESCRIPTION
      : (draft.description ?? '');
  const description = textField(
    errors,
    'description',
    descriptionInput.trim(),
    COURSE_DESCRIPTION_MAX_LENGTH,
    false,
  );

  if (!columnsOk) {
    return {
      plan: { name, description, chapters: [], warnings },
      errors,
    };
  }

  assertUnique(errors, 'Розділи', workbook.sections.rows, 'section_id');
  assertUnique(errors, 'Теми', workbook.topics.rows, 'topic_id');
  assertUnique(errors, 'Уроки', workbook.lessons.rows, 'lesson_id');
  assertUnique(errors, 'Матеріали', workbook.materials.rows, 'material_id');
  assertUnique(errors, 'Тести', workbook.tests.rows, 'test_id');
  assertUnique(errors, 'Питання', workbook.questions.rows, 'question_id');
  assertUnique(
    errors,
    'Варіанти відповідей',
    workbook.options.rows,
    'option_id',
  );

  const sectionIds = new Set(
    workbook.sections.rows.map((row) => row.section_id),
  );
  const topicsBySection = groupBy(workbook.topics.rows, 'section_id');
  for (const topic of workbook.topics.rows) {
    if (!sectionIds.has(topic.section_id)) {
      pushError(
        errors,
        topic.topic_id || 'topic_id',
        `Тема ${topic.topic_id} посилається на невідомий розділ ${topic.section_id}.`,
      );
    }
  }

  const topicSection = new Map(
    workbook.topics.rows.map((topic) => [topic.topic_id, topic.section_id]),
  );
  const lessonsByTopic = groupBy(workbook.lessons.rows, 'topic_id');
  for (const lesson of workbook.lessons.rows) {
    if (!topicSection.has(lesson.topic_id)) {
      pushError(
        errors,
        lesson.lesson_id || 'lesson_id',
        `Урок ${lesson.lesson_id} посилається на невідому тему ${lesson.topic_id}.`,
      );
    }
  }

  const materialsByLesson = groupBy(workbook.materials.rows, 'lesson_id');
  const lessonIds = new Set(workbook.lessons.rows.map((row) => row.lesson_id));
  for (const material of workbook.materials.rows) {
    if (!lessonIds.has(material.lesson_id)) {
      pushError(
        errors,
        material.material_id || 'material_id',
        `Матеріал ${material.material_id} посилається на невідомий урок ${material.lesson_id}.`,
      );
    }
  }

  const testsByLesson = groupBy(workbook.tests.rows, 'lesson_id');
  for (const [lessonId, tests] of testsByLesson) {
    if (!lessonIds.has(lessonId)) {
      pushError(
        errors,
        lessonId || 'lesson_id',
        `Тест посилається на невідомий урок ${lessonId}.`,
      );
    }
    if (tests.length > 1) {
      pushError(
        errors,
        lessonId,
        `В уроку ${lessonId} більше одного тесту. API тримає один тест на урок.`,
      );
    }
  }

  const questionsByTest = groupBy(workbook.questions.rows, 'test_id');
  const testIds = new Set(workbook.tests.rows.map((row) => row.test_id));
  for (const question of workbook.questions.rows) {
    if (!testIds.has(question.test_id)) {
      pushError(
        errors,
        question.question_id || 'question_id',
        `Питання ${question.question_id} посилається на невідомий тест ${question.test_id}.`,
      );
    }
  }

  const optionsByQuestion = groupBy(workbook.options.rows, 'question_id');
  const questionIds = new Set(
    workbook.questions.rows.map((row) => row.question_id),
  );
  for (const option of workbook.options.rows) {
    if (!questionIds.has(option.question_id)) {
      pushError(
        errors,
        option.option_id || 'option_id',
        `Варіант ${option.option_id} посилається на невідоме питання ${option.question_id}.`,
      );
    }
  }

  const usedNames = new Set(
    [...(draft.takenTestNames ?? [])].map((item) => item.toLowerCase()),
  );
  let emptyOptions = 0;
  let questionsWithEmptyOptions = 0;
  let filledEmptyOptions = 0;
  let unsupportedFiles = 0;
  let notPublishable = 0;
  const renamed: string[] = [];

  const chapters: ImportChapter[] = sortedBy(
    workbook.sections.rows,
    'section_id',
  ).map((section) => {
    const title =
      textField(
        errors,
        section.section_id || 'section_title_uk',
        section.section_title_uk ?? '',
        STRUCTURE_TITLE_MAX_LENGTH,
        true,
      ) ?? '';
    const sectionDescription = textField(
      errors,
      section.section_id || 'description_uk',
      section.description_uk ?? '',
      COURSE_DESCRIPTION_MAX_LENGTH,
      false,
    );
    if (parseOrder(section.sort_order ?? '') === null) {
      pushError(
        errors,
        section.section_id || 'sort_order',
        `Розділ ${section.section_id}: sort_order має бути цілим числом від 1.`,
      );
    }

    const topics = sortedBy(
      topicsBySection.get(section.section_id) ?? [],
      'topic_id',
    );
    const lessonRows = topics.flatMap((topic) =>
      sortedBy(lessonsByTopic.get(topic.topic_id) ?? [], 'lesson_id'),
    );

    const lessons: ImportLesson[] = lessonRows.map((lesson) => {
      const lessonTitle =
        textField(
          errors,
          lesson.lesson_id || 'lesson_title_uk',
          lesson.lesson_title_uk ?? '',
          STRUCTURE_TITLE_MAX_LENGTH,
          true,
        ) ?? '';
      const about = lessonDescription(lesson);
      if (
        about &&
        (!plain(about) || about.length > COURSE_DESCRIPTION_MAX_LENGTH)
      ) {
        pushError(
          errors,
          lesson.lesson_id || 'learning_objective_uk',
          `Урок ${lesson.lesson_id}: опис не вміщається в поле уроку або містить недопустимі символи.`,
        );
      }
      if (parseOrder(lesson.sort_order ?? '') === null) {
        pushError(
          errors,
          lesson.lesson_id || 'sort_order',
          `Урок ${lesson.lesson_id}: sort_order має бути цілим числом від 1.`,
        );
      }

      const materials = sortedBy(
        materialsByLesson.get(lesson.lesson_id) ?? [],
        'material_id',
      ).flatMap((material) => {
        const built = buildMaterial(errors, material, {
          onUnsupported: () => {
            unsupportedFiles += 1;
          },
        });
        return built ? [built] : [];
      });

      const testRow = (testsByLesson.get(lesson.lesson_id) ?? [])[0];
      const test = testRow
        ? buildTest(errors, warnings, testRow, {
            lessonExcelId: lesson.lesson_id,
            usedNames,
            renamed,
            questionsByTest,
            optionsByQuestion,
            onEmptyOptions: (count, filled) => {
              emptyOptions += count;
              filledEmptyOptions += filled;
              if (count > 0) {
                questionsWithEmptyOptions += 1;
              }
            },
            onNotPublishable: () => {
              notPublishable += 1;
            },
          })
        : null;

      return {
        excelId: lesson.lesson_id,
        title: lessonTitle,
        description: about,
        materials,
        test,
      };
    });

    return {
      title,
      description: sectionDescription,
      lessons,
    };
  });

  if (workbook.sections.rows.length === 0) {
    pushError(errors, 'file', 'У книзі немає розділів.');
  }
  warnings.push(
    'Теми не створюються: в API немає Topic, уроки потрапляють у розділ через topic_id → section_id.',
  );
  warnings.push(
    'Аркуші «Ілюстрації» і «Джерела» окремо не імпортуються. Зображення беруться з матеріалів уроку.',
  );
  warnings.push(
    'estimated_minutes і пояснення питань не мають полів в API і не зберігаються.',
  );
  if (unsupportedFiles > 0) {
    warnings.push(
      `${unsupportedFiles} локальних файлів мають тип, який не завантажується в /uploads/materials. Текст збережено як TEXT.`,
    );
  }
  if (filledEmptyOptions > 0) {
    warnings.push(
      `${filledEmptyOptions} порожніх неправильних варіантів заповнено типовими відволікаючими відповідями з цього пакета.`,
    );
  }
  if (emptyOptions > 0) {
    warnings.push(
      `Пропущено ${emptyOptions} порожніх варіантів у ${questionsWithEmptyOptions} питаннях.`,
    );
  }
  if (notPublishable > 0) {
    warnings.push(
      `${notPublishable} питань не пройдуть публікацію: потрібні варіанти за типом питання. Курс лишається чернеткою.`,
    );
  }

  return {
    plan: { name, description, chapters, warnings },
    errors,
  };
}

function buildMaterial(
  errors: FieldError[],
  row: Row,
  hooks: { onUnsupported: () => void },
): ImportMaterial | null {
  const field = row.material_id || 'material_id';
  const title = textField(
    errors,
    field,
    row.title_uk ?? '',
    STRUCTURE_TITLE_MAX_LENGTH,
    true,
  );
  if (parseOrder(row.sort_order ?? '') === null) {
    pushError(
      errors,
      field,
      `Матеріал ${row.material_id}: sort_order має бути цілим числом від 1.`,
    );
  }
  const typeName = row.material_type ?? '';
  if (!MATERIAL_TYPES.has(typeName)) {
    pushError(
      errors,
      field,
      `Матеріал ${row.material_id}: невідомий type «${typeName}».`,
    );
    return null;
  }
  const type = typeName as CourseMaterialType;
  const content = row.content_uk ?? '';
  const asset = row.asset_reference ?? '';
  if (content && !plain(content)) {
    pushError(errors, field, UNSAFE_TEXT_MESSAGE);
    return null;
  }
  if (!title) {
    return null;
  }

  if (type === CourseMaterialType.TEXT) {
    if (content.length > MATERIAL_BODY_MAX_LENGTH) {
      pushError(
        errors,
        field,
        `Матеріал ${row.material_id}: текст довший за ліміт.`,
      );
      return null;
    }
    return { title, type, body: content || null };
  }

  if (type === CourseMaterialType.LINK || type === CourseMaterialType.VIDEO) {
    const url = isHttpUrl(content) ? content : asset;
    if (!isHttpUrl(url)) {
      pushError(
        errors,
        field,
        `Матеріал ${row.material_id}: для ${type} потрібна адреса http(s).`,
      );
      return null;
    }
    return { title, type, body: url };
  }

  if (isHttpUrl(asset) || isHttpUrl(content)) {
    return {
      title,
      type,
      body: isHttpUrl(asset) ? asset : content,
    };
  }

  const reference = asset || content;
  const extension = extensionOf(reference);
  const brief =
    content && !isHttpUrl(content) ? content : row.alt_text_uk || null;
  if (brief && brief.length > MATERIAL_BODY_MAX_LENGTH) {
    pushError(
      errors,
      field,
      `Матеріал ${row.material_id}: текст довший за ліміт.`,
    );
    return null;
  }
  if (extension === '.svg' || RASTER_EXTENSIONS.has(extension)) {
    return {
      title,
      type,
      body: null,
      uploadPath: reference,
      fallbackText: brief,
    };
  }
  if (reference) {
    hooks.onUnsupported();
    return brief ? { title, type: CourseMaterialType.TEXT, body: brief } : null;
  }
  pushError(
    errors,
    field,
    `Матеріал ${row.material_id}: для ${type} потрібен файл або адреса http(s).`,
  );
  return null;
}

function buildTest(
  errors: FieldError[],
  warnings: string[],
  row: Row,
  input: {
    lessonExcelId: string;
    usedNames: Set<string>;
    renamed: string[];
    questionsByTest: Map<string, Row[]>;
    optionsByQuestion: Map<string, Row[]>;
    onEmptyOptions: (skipped: number, filled: number) => void;
    onNotPublishable: () => void;
  },
): ImportTest | null {
  const field = row.test_id || 'test_id';
  const rawName = textField(
    errors,
    field,
    row.title_uk ?? '',
    TEST_NAME_MAX_LENGTH,
    true,
  );
  if (!rawName) {
    return null;
  }
  const name = allocateTestName(rawName, input.lessonExcelId, input.usedNames);
  if (name !== rawName) {
    input.renamed.push(name);
    warnings.push(
      `Назву тесту «${rawName}» вже зайнято. Збережено як «${name}».`,
    );
  }
  const description = textField(
    errors,
    field,
    row.description_uk ?? '',
    COURSE_DESCRIPTION_MAX_LENGTH,
    false,
  );
  const passingScore = Number(row.passing_score);
  if (
    !/^\d+$/.test(row.passing_score ?? '') ||
    passingScore < PASSING_SCORE_MIN ||
    passingScore > PASSING_SCORE_MAX
  ) {
    pushError(
      errors,
      field,
      `Тест ${row.test_id}: passing_score має бути цілим числом від ${PASSING_SCORE_MIN} до ${PASSING_SCORE_MAX}.`,
    );
  }

  const questions = sortedBy(
    input.questionsByTest.get(row.test_id) ?? [],
    'question_id',
  ).flatMap((question) => {
    const built = buildQuestion(errors, question, input.optionsByQuestion, {
      onEmptyOptions: input.onEmptyOptions,
      onNotPublishable: input.onNotPublishable,
    });
    return built ? [built] : [];
  });

  return {
    name,
    description,
    passingScore: Number.isInteger(passingScore)
      ? passingScore
      : PASSING_SCORE_MIN,
    questions,
  };
}

function buildQuestion(
  errors: FieldError[],
  row: Row,
  optionsByQuestion: Map<string, Row[]>,
  hooks: {
    onEmptyOptions: (skipped: number, filled: number) => void;
    onNotPublishable: () => void;
  },
): ImportQuestion | null {
  const field = row.question_id || 'question_id';
  const text = textField(
    errors,
    field,
    row.question_text_uk ?? '',
    QUESTION_TEXT_MAX_LENGTH,
    true,
  );
  if (parseOrder(row.sort_order ?? '') === null) {
    pushError(
      errors,
      field,
      `Питання ${row.question_id}: sort_order має бути цілим числом від 1.`,
    );
  }
  const typeName = row.question_type ?? '';
  if (!QUESTION_TYPES.has(typeName)) {
    pushError(
      errors,
      field,
      `Питання ${row.question_id}: невідомий type «${typeName}».`,
    );
    return null;
  }
  if (!text) {
    return null;
  }
  const type = typeName as TheoryTestFormat;
  const optionRows = sortedBy(
    optionsByQuestion.get(row.question_id) ?? [],
    'option_id',
  );
  const options: ImportOption[] = [];
  let empty = 0;
  let filled = 0;
  for (const option of optionRows) {
    const optionText = option.option_text_uk ?? '';
    if (!optionText) {
      const flagged = parseCorrectFlag(option.is_correct ?? '');
      if (flagged === false) {
        options.push({
          text: EMPTY_INCORRECT_OPTION_TEXTS[
            filled % EMPTY_INCORRECT_OPTION_TEXTS.length
          ],
          isCorrect: false,
        });
        filled += 1;
      } else {
        empty += 1;
      }
      continue;
    }
    if (!plain(optionText) || optionText.length > OPTION_TEXT_MAX_LENGTH) {
      pushError(
        errors,
        option.option_id || field,
        `Варіант ${option.option_id}: текст порожній, задовгий або містить недопустимі символи.`,
      );
      continue;
    }
    const isCorrect = parseCorrectFlag(option.is_correct ?? '');
    if (isCorrect === null) {
      pushError(
        errors,
        option.option_id || field,
        `Варіант ${option.option_id}: is_correct має бути TRUE або FALSE.`,
      );
      continue;
    }
    options.push({ text: optionText, isCorrect });
  }
  hooks.onEmptyOptions(empty, filled);
  if (questionRuleErrors(type, options).length > 0) {
    hooks.onNotPublishable();
  }
  const correct = options.filter((option) => option.isCorrect).length;
  if (
    (type === TheoryTestFormat.SINGLE_CHOICE ||
      type === TheoryTestFormat.TRUE_FALSE) &&
    correct > 1
  ) {
    pushError(
      errors,
      field,
      `Питання ${row.question_id}: для ${type} можна позначити лише одну правильну відповідь.`,
    );
  }
  return { text, type, options };
}
