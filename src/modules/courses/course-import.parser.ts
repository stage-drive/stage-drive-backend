import { isURL } from 'class-validator';
import ExcelJS from 'exceljs';
import { fieldBadRequest } from '../../common/validation/field-error';

export type SheetTable = {
  headers: string[];
  rows: Record<string, string>[];
};

export type CourseWorkbook = {
  sections: SheetTable;
  topics: SheetTable;
  lessons: SheetTable;
  materials: SheetTable;
  tests: SheetTable;
  questions: SheetTable;
  options: SheetTable;
};

const SHEET_NAMES = {
  sections: 'Розділи',
  topics: 'Теми',
  lessons: 'Уроки',
  materials: 'Матеріали',
  tests: 'Тести',
  questions: 'Питання',
  options: 'Варіанти відповідей',
} as const;

function cellToString(value: ExcelJS.CellValue): string {
  if (value == null) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text ?? '').join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      const text = value.text.trim();
      if (
        text &&
        isURL(text, { protocols: ['http', 'https'], require_protocol: true })
      ) {
        return value.text;
      }
      if ('hyperlink' in value && typeof value.hyperlink === 'string') {
        return value.hyperlink;
      }
      return value.text;
    }
    if ('result' in value && value.result != null) {
      return cellToString(value.result);
    }
  }
  return '';
}

function readSheet(workbook: ExcelJS.Workbook, name: string): SheetTable {
  const sheet = workbook.getWorksheet(name);
  if (!sheet) {
    throw fieldBadRequest('file', `У книзі немає аркуша «${name}».`);
  }

  const headers: string[] = [];
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, column) => {
    headers[column] = cellToString(cell.value).trim();
  });

  const rows: Record<string, string>[] = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) {
      return;
    }
    const record: Record<string, string> = {};
    let filled = false;
    for (let column = 1; column < headers.length; column += 1) {
      const header = headers[column];
      if (!header) {
        continue;
      }
      const value = cellToString(row.getCell(column).value).trim();
      record[header] = value;
      if (value !== '') {
        filled = true;
      }
    }
    if (filled) {
      rows.push(record);
    }
  });

  return { headers: headers.filter((header) => header), rows };
}

/** Читає книгу курсу. Excel ID лишаються в рядках і в базу не пишуться. */
export async function readCourseWorkbook(
  file: Buffer,
): Promise<CourseWorkbook> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(file as unknown as ExcelJS.Buffer);
  } catch {
    throw fieldBadRequest('file', 'Файл не є книгою Excel .xlsx.');
  }

  return {
    sections: readSheet(workbook, SHEET_NAMES.sections),
    topics: readSheet(workbook, SHEET_NAMES.topics),
    lessons: readSheet(workbook, SHEET_NAMES.lessons),
    materials: readSheet(workbook, SHEET_NAMES.materials),
    tests: readSheet(workbook, SHEET_NAMES.tests),
    questions: readSheet(workbook, SHEET_NAMES.questions),
    options: readSheet(workbook, SHEET_NAMES.options),
  };
}
