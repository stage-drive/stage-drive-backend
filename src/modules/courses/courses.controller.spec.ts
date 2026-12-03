import { HttpStatus } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { AuthGuard } from '../auth/auth.guard';
import { ROLES_KEY } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import {
  COURSE_IMPORT_ROLES,
  CourseImportService,
} from './course-import.service';
import { CoursesController } from './courses.controller';
import {
  COURSE_ARCHIVE_ROLES,
  COURSE_LIST_ROLES,
  COURSE_WRITE_ROLES,
  CoursesService,
} from './courses.service';

const importWorkbook = jest.fn();
const importService = {
  importWorkbook,
} as unknown as CourseImportService;

describe('CoursesController', () => {
  it('applies AuthGuard and RolesGuard to the whole controller', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CoursesController)).toEqual([
      AuthGuard,
      RolesGuard,
    ]);
  });

  it('restricts the course list to ADMIN and TEACHER', () => {
    const roles = new Reflector().get<UserRole[]>(
      ROLES_KEY,
      // eslint-disable-next-line @typescript-eslint/unbound-method -- only reads decorator metadata, never invoked
      CoursesController.prototype.list,
    );

    expect(roles).toEqual([...COURSE_LIST_ROLES]);
  });

  it('passes the current user to the service', async () => {
    const response = { courses: [] };
    const coursesService = { list: jest.fn().mockResolvedValue(response) };
    const controller = new CoursesController(
      coursesService as unknown as CoursesService,
      importService,
    );
    const user = { id: 'admin-1', organizationId: 'org-1' };

    await expect(controller.list(user as never)).resolves.toBe(response);
    expect(coursesService.list).toHaveBeenCalledWith(user);
  });

  it.each(['create', 'update', 'changePublication'] as const)(
    'opens %s to ADMIN and TEACHER',
    (method) => {
      const roles = new Reflector().get<UserRole[]>(
        ROLES_KEY,
        // eslint-disable-next-line @typescript-eslint/unbound-method -- only reads decorator metadata, never invoked
        CoursesController.prototype[method],
      );

      expect(roles).toEqual([...COURSE_WRITE_ROLES]);
    },
  );

  it('restricts import to ADMIN', () => {
    const roles = new Reflector().get<UserRole[]>(
      ROLES_KEY,
      // eslint-disable-next-line @typescript-eslint/unbound-method -- only reads decorator metadata, never invoked
      CoursesController.prototype.importCourse,
    );

    expect(roles).toEqual([...COURSE_IMPORT_ROLES]);
  });

  it('restricts archive to ADMIN', () => {
    const roles = new Reflector().get<UserRole[]>(
      ROLES_KEY,
      // eslint-disable-next-line @typescript-eslint/unbound-method -- only reads decorator metadata, never invoked
      CoursesController.prototype.archive,
    );

    expect(roles).toEqual([...COURSE_ARCHIVE_ROLES]);
  });

  it('answers 201 when a course is created', () => {
    expect(
      Reflect.getMetadata(
        HTTP_CODE_METADATA,
        // eslint-disable-next-line @typescript-eslint/unbound-method -- only reads decorator metadata, never invoked
        CoursesController.prototype.create,
      ),
    ).toBe(HttpStatus.CREATED);
  });

  describe('write endpoints', () => {
    const user = { id: 'admin-1', organizationId: 'org-1' };
    const response = { id: 'course-1' };
    const coursesService = {
      create: jest.fn().mockResolvedValue(response),
      update: jest.fn().mockResolvedValue(response),
      changePublication: jest.fn().mockResolvedValue(response),
      archive: jest.fn().mockResolvedValue(response),
    };
    const controller = new CoursesController(
      coursesService as unknown as CoursesService,
      importService,
    );

    it('create passes the current user and body to the service', async () => {
      const body = { name: 'Теоретичний курс' };

      await expect(controller.create(user as never, body)).resolves.toBe(
        response,
      );
      expect(coursesService.create).toHaveBeenCalledWith(user, body);
    });

    it('update passes the current user, id and body to the service', async () => {
      const body = { description: null };

      await expect(
        controller.update(user as never, 'course-1', body),
      ).resolves.toBe(response);
      expect(coursesService.update).toHaveBeenCalledWith(
        user,
        'course-1',
        body,
      );
    });

    it('changePublication passes the current user, id and body to the service', async () => {
      const body = { publicationStatus: 'PUBLISHED' as const };

      await expect(
        controller.changePublication(user as never, 'course-1', body),
      ).resolves.toBe(response);
      expect(coursesService.changePublication).toHaveBeenCalledWith(
        user,
        'course-1',
        body,
      );
    });

    it('importCourse passes the workbook bytes and options to the service', async () => {
      const file = {
        originalname: 'course.xlsx',
        buffer: Buffer.from('xlsx'),
      } as Express.Multer.File;
      importWorkbook.mockResolvedValue({ courseId: 'course-1' });

      await expect(
        controller.importCourse(user as never, file, { publish: 'true' }),
      ).resolves.toEqual({ courseId: 'course-1' });
      expect(importWorkbook).toHaveBeenCalledWith(user, file.buffer, {
        name: undefined,
        description: undefined,
        imagesDir: undefined,
        publish: true,
      });
    });

    it('archive passes the current user and id to the service', async () => {
      await expect(controller.archive(user as never, 'course-1')).resolves.toBe(
        response,
      );
      expect(coursesService.archive).toHaveBeenCalledWith(user, 'course-1');
    });
  });
});
