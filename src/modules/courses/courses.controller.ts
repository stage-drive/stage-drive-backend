import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { User } from '@prisma/client';
import { memoryStorage } from 'multer';
import { ImageUploadInterceptor } from '../../common/files/image-upload.interceptor';
import { fieldBadRequest } from '../../common/validation/field-error';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import {
  COURSE_IMPORT_MAX_BYTES,
  COURSE_IMPORT_TOO_LARGE_MESSAGE,
  CourseImportResultDto,
  ImportCourseRequestDto,
} from './course-import.dto';
import {
  COURSE_IMPORT_ROLES,
  CourseImportService,
  parsePublishFlag,
} from './course-import.service';
import {
  CourseDto,
  CourseListDto,
  CreateCourseDto,
  UpdateCourseDto,
  UpdateCoursePublicationDto,
} from './courses.dto';
import {
  COURSE_ARCHIVE_ROLES,
  COURSE_LIST_ROLES,
  COURSE_WRITE_ROLES,
  CoursesService,
} from './courses.service';

@ApiTags('courses')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Потрібен access token' })
@Controller('courses')
@UseGuards(AuthGuard, RolesGuard)
export class CoursesController {
  constructor(
    private readonly coursesService: CoursesService,
    private readonly courseImportService: CourseImportService,
  ) {}

  @Get()
  @Roles(...COURSE_LIST_ROLES)
  @ApiOperation({
    summary: 'Список теоретичних курсів своєї автошколи',
    description:
      'ADMIN і TEACHER бачать усі курси своєї автошколи. ' +
      'Поля: id, назва, статус і publicationStatus. ' +
      'Повну структуру (розділи, уроки, матеріали) повертає GET /courses/{courseId}. ' +
      'Групі можна призначити лише ACTIVE-курс (PATCH /groups/{id}/course). ' +
      'Курси інших організацій не повертаються. Якщо курсів немає, повертається порожній масив.',
  })
  @ApiOkResponse({ type: CourseListDto })
  @ApiForbiddenResponse({
    description: 'Список курсів доступний ADMIN і TEACHER.',
  })
  @ApiNotFoundResponse({
    description: 'Автошколу не знайдено або її видалено.',
  })
  list(@CurrentUser() user: User) {
    return this.coursesService.list(user);
  }

  @Post()
  @Roles(...COURSE_WRITE_ROLES)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Створити теоретичний курс своєї автошколи',
    description:
      'ADMIN або TEACHER створює курс у своїй організації. organizationId береться з access token і не приймається в тілі. ' +
      'Новий курс завжди має статус ACTIVE і publicationStatus DRAFT: студенти його ще не бачать. ' +
      'Назва унікальна серед активних курсів автошколи без урахування регістру. ' +
      'Опис необов’язковий: порожній рядок зберігається як null.',
  })
  @ApiCreatedResponse({ type: CourseDto })
  @ApiBadRequestResponse({
    description:
      'Некоректне тіло запиту. Тіло містить errors: [{ field, message }].',
  })
  @ApiForbiddenResponse({
    description: 'Створювати курси може ADMIN або TEACHER своєї автошколи.',
  })
  @ApiNotFoundResponse({
    description: 'Автошколу не знайдено або її видалено.',
  })
  @ApiConflictResponse({
    description:
      'Активний курс з такою назвою вже є. Тіло містить errors: [{ field: name, message }].',
  })
  create(@CurrentUser() user: User, @Body() body: CreateCourseDto) {
    return this.coursesService.create(user, body);
  }

  @Post('import')
  @Roles(...COURSE_IMPORT_ROLES)
  @HttpCode(HttpStatus.CREATED)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Імпортувати теоретичний курс з книги Excel',
    description:
      'ADMIN заливає .xlsx пакета курсу. Створюється курс DRAFT своєї автошколи: ' +
      'розділи, уроки (тема Excel лише вказує розділ), матеріали, тести уроків і питання з варіантами. ' +
      'Excel ID в базу не пишуться. Теорія береться з аркуша матеріалів. ' +
      'maxAttempts тесту уроку завжди 3. Публікація вимкнена, доки publish не дорівнює true: ' +
      'тоді спочатку тести, потім уроки, потім курс. ' +
      'Локальні SVG не копіюються в /uploads/materials: текст брифу зберігається як TEXT, а відповідь містить warnings.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        name: { type: 'string' },
        description: { type: 'string' },
        publish: { type: 'string', example: 'false' },
        imagesDir: { type: 'string' },
      },
    },
  })
  @ApiCreatedResponse({ type: CourseImportResultDto })
  @ApiBadRequestResponse({
    description:
      'Файл не є .xlsx або книга не збігається з мапінгом. Тіло містить errors: [{ field, message }].',
  })
  @ApiForbiddenResponse({
    description: 'Імпортувати курс може лише ADMIN своєї автошколи.',
  })
  @ApiPayloadTooLargeResponse({ description: 'Книга більша за 20 МБ.' })
  @UseInterceptors(
    new ImageUploadInterceptor('file', COURSE_IMPORT_TOO_LARGE_MESSAGE),
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: COURSE_IMPORT_MAX_BYTES },
    }),
  )
  importCourse(
    @CurrentUser() user: User,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: ImportCourseRequestDto,
  ) {
    if (!file) {
      throw fieldBadRequest('file', 'Додайте файл .xlsx.');
    }
    const filename = file.originalname?.toLowerCase() ?? '';
    if (!filename.endsWith('.xlsx')) {
      throw fieldBadRequest('file', 'Потрібен файл .xlsx.');
    }
    return this.courseImportService.importWorkbook(user, file.buffer, {
      name: body.name,
      description: body.description,
      imagesDir: body.imagesDir,
      publish: parsePublishFlag(body.publish),
    });
  }

  @Patch(':id')
  @Roles(...COURSE_WRITE_ROLES)
  @ApiOperation({
    summary: 'Редагувати теоретичний курс своєї автошколи',
    description:
      'ADMIN або TEACHER змінює name або description курсу своєї організації. ' +
      'Курс іншої автошколи повертає 404. null у description очищає опис. ' +
      'Статус, publicationStatus і organizationId цим запитом не змінюються.',
  })
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Id курсу своєї автошколи.',
  })
  @ApiOkResponse({ type: CourseDto })
  @ApiBadRequestResponse({
    description:
      'Некоректне тіло, порожнє тіло або id не UUID. Тіло містить errors: [{ field, message }].',
  })
  @ApiForbiddenResponse({
    description: 'Редагувати курси може ADMIN або TEACHER своєї автошколи.',
  })
  @ApiNotFoundResponse({
    description:
      'Курс не знайдено або він належить іншій автошколі. Також якщо автошколу видалено.',
  })
  @ApiConflictResponse({
    description:
      'Активний курс з такою назвою вже є. Тіло містить errors: [{ field: name, message }].',
  })
  update(
    @CurrentUser() user: User,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: UpdateCourseDto,
  ) {
    return this.coursesService.update(user, id, body);
  }

  @Patch(':id/publication')
  @Roles(...COURSE_WRITE_ROLES)
  @ApiOperation({
    summary: 'Опублікувати або зняти з публікації теоретичний курс',
    description:
      'ADMIN або TEACHER змінює publicationStatus курсу своєї автошколи. ' +
      'PUBLISHED відкриває розділи, уроки та матеріали студентам, у яких є активне зарахування ' +
      'в групу з цим курсом (GET /courses/current і GET /courses/{courseId}/content). ' +
      'DRAFT знову ховає контент, навіть якщо курс лишається призначеним групі. ' +
      'Повтор того самого статусу повертає курс без запису. ' +
      'ARCHIVED-курс опублікувати не можна. Курс іншої автошколи повертає 404. ' +
      'Відповідь містить збережений publicationStatus.',
  })
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Id курсу своєї автошколи.',
  })
  @ApiOkResponse({ type: CourseDto })
  @ApiBadRequestResponse({
    description:
      'id не UUID, publicationStatus відсутній або не DRAFT і не PUBLISHED, або зайві поля. ' +
      'Тіло містить errors: [{ field, message }].',
  })
  @ApiForbiddenResponse({
    description:
      'Змінювати публікацію курсу може ADMIN або TEACHER своєї автошколи. ' +
      'Архівований курс опублікувати не можна.',
  })
  @ApiNotFoundResponse({
    description:
      'Курс не знайдено або він належить іншій автошколі. Також якщо автошколу видалено.',
  })
  @ApiConflictResponse({
    description: 'Архівований курс не можна опублікувати.',
  })
  changePublication(
    @CurrentUser() user: User,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: UpdateCoursePublicationDto,
  ) {
    return this.coursesService.changePublication(user, id, body);
  }

  @Delete(':id')
  @Roles(...COURSE_ARCHIVE_ROLES)
  @ApiOperation({
    summary: 'Видалити теоретичний курс своєї автошколи',
    description:
      'ADMIN архівує курс своєї організації: status стає ARCHIVED, рядок з бази не зникає. ' +
      'Розділи, уроки, матеріали, прогрес студентів і вже призначені групи лишаються. ' +
      'Архівований курс не можна призначити новій групі. Студенти груп, яким він уже призначений, ' +
      'перестають бачити контент, навіть якщо publicationStatus лишається PUBLISHED. ' +
      'Назва знову доступна для нового ACTIVE-курсу. Повтор для вже архівованого курсу повертає його без запису. ' +
      'Курс іншої автошколи повертає 404.',
  })
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Id курсу своєї автошколи.',
  })
  @ApiOkResponse({ type: CourseDto })
  @ApiBadRequestResponse({
    description: 'id не UUID.',
  })
  @ApiForbiddenResponse({
    description: 'Видаляти курси може лише ADMIN.',
  })
  @ApiNotFoundResponse({
    description:
      'Курс не знайдено або він належить іншій автошколі. Також якщо автошколу видалено.',
  })
  archive(
    @CurrentUser() user: User,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.coursesService.archive(user, id);
  }
}
