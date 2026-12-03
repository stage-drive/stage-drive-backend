import 'dotenv/config';
import { readFileSync } from 'fs';
import { HttpException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { buildCourseImportPlan } from './modules/courses/course-import.plan';
import { readCourseWorkbook } from './modules/courses/course-import.parser';
import {
  CourseImportService,
  parsePublishFlag,
} from './modules/courses/course-import.service';
import { PrismaService } from './prisma/prisma.service';

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) {
    return undefined;
  }
  return process.argv[index + 1];
}

function usage(): never {
  console.error(
    'Використання: npm run courses:import -- --file <книга.xlsx> --email <admin> [--images <каталог>] [--name <назва>] [--description <опис>] [--publish] [--dry-run]',
  );
  process.exit(1);
}

function countPlan(plan: {
  chapters: {
    lessons: {
      materials: unknown[];
      test: { questions: { options: unknown[] }[] } | null;
    }[];
  }[];
}) {
  let lessons = 0;
  let materials = 0;
  let tests = 0;
  let questions = 0;
  let options = 0;
  for (const chapter of plan.chapters) {
    lessons += chapter.lessons.length;
    for (const lesson of chapter.lessons) {
      materials += lesson.materials.length;
      if (!lesson.test) {
        continue;
      }
      tests += 1;
      questions += lesson.test.questions.length;
      for (const question of lesson.test.questions) {
        options += question.options.length;
      }
    }
  }
  return {
    chapters: plan.chapters.length,
    lessons,
    materials,
    tests,
    questions,
    options,
  };
}

async function dryRun(file: string, name?: string): Promise<void> {
  const workbook = await readCourseWorkbook(readFileSync(file));
  const { plan, errors } = buildCourseImportPlan(workbook, { name });
  const counts = countPlan(plan);
  console.log(
    JSON.stringify({ ...counts, errors, warnings: plan.warnings }, null, 2),
  );
  if (errors.length > 0) {
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const file = argument('--file');
  const email = argument('--email');
  const images = argument('--images');
  const name = argument('--name');
  const description = argument('--description');
  const publish = parsePublishFlag(
    process.argv.includes('--publish') ? 'true' : 'false',
  );
  const dry = process.argv.includes('--dry-run');
  if (!file) {
    usage();
  }
  if (dry) {
    await dryRun(file, name);
    return;
  }
  if (!email) {
    usage();
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });
  try {
    const prisma = app.get(PrismaService);
    const actor = await prisma.user.findFirst({
      where: {
        email: { equals: email, mode: 'insensitive' },
        deletedAt: null,
      },
    });
    if (!actor) {
      throw new Error(`Користувача ${email} не знайдено.`);
    }
    const importer = app.get(CourseImportService);
    const result = await importer.importWorkbook(actor, readFileSync(file), {
      name,
      description,
      imagesDir: images,
      publish,
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await app.close();
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    return typeof response === 'string' ? response : JSON.stringify(response);
  }
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  return 'Імпорт не виконано.';
}

void main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exit(1);
});
