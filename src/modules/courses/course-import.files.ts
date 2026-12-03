import { randomUUID } from 'crypto';
import { copyFile, readFile, stat } from 'fs/promises';
import { existsSync, statSync } from 'fs';
import { isAbsolute, join, posix, relative, resolve } from 'path';
import {
  ensureUploadDir,
  matchesImageSignature,
  publicUploadUrl,
} from '../../common/files/image-upload';
import {
  MATERIAL_MAX_SIZE,
  MATERIAL_UPLOAD_SUBDIR,
} from '../../common/files/material-upload';

const RASTER_EXTENSIONS = ['.webp', '.png', '.jpg', '.jpeg', '.gif'];

const RASTER_TYPES: { mime: string; extension: string }[] = [
  { mime: 'image/jpeg', extension: '.jpg' },
  { mime: 'image/png', extension: '.png' },
  { mime: 'image/webp', extension: '.webp' },
  { mime: 'image/gif', extension: '.gif' },
];

export type StoredMaterialFile = {
  url: string;
  diskPath: string;
};

/** Excel лишає images/file.svg, а поруч уже лежить file.webp. */
function rasterAlternatives(relativePath: string): string[] {
  const dot = relativePath.lastIndexOf('.');
  if (dot <= 0) {
    return [relativePath];
  }
  const extension = relativePath.slice(dot).toLowerCase();
  if (RASTER_EXTENSIONS.includes(extension)) {
    return [relativePath];
  }
  const stem = relativePath.slice(0, dot);
  return [relativePath, ...RASTER_EXTENSIONS.map((item) => `${stem}${item}`)];
}

function insideDirectory(root: string, target: string): boolean {
  const fromRoot = relative(root, target);
  return fromRoot !== '' && !fromRoot.startsWith('..') && !isAbsolute(fromRoot);
}

/**
 * Шукає файл за посиланням Excel (`images/file.svg`) у каталозі зображень.
 * Каталог може бути і `content/pdr-ua`, і самою папкою `images`.
 */
export function findLocalImage(
  imagesDir: string,
  reference: string,
): string | null {
  const normalized = reference.replace(/\\/g, '/').replace(/^\/+/, '');
  if (
    !normalized ||
    normalized.includes('\0') ||
    normalized.split('/').includes('..')
  ) {
    return null;
  }
  const relatives = [normalized];
  if (normalized.toLowerCase().startsWith('images/')) {
    relatives.push(normalized.slice('images/'.length));
  }
  relatives.push(posix.basename(normalized));

  const root = resolve(imagesDir);
  const seen = new Set<string>();
  for (const candidate of relatives.flatMap(rasterAlternatives)) {
    if (!candidate || seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    const target = resolve(root, candidate);
    if (!insideDirectory(root, target)) {
      continue;
    }
    if (!existsSync(target)) {
      continue;
    }
    const info = statSync(target);
    if (info.isFile()) {
      return target;
    }
  }
  return null;
}

/** Копіює JPEG, PNG, WEBP або GIF у /uploads/materials. SVG і чужі файли — null. */
export async function storeRasterMaterial(
  imagesDir: string,
  reference: string,
  ownerId: string,
): Promise<StoredMaterialFile | null> {
  const source = findLocalImage(imagesDir, reference);
  if (!source) {
    return null;
  }
  const info = await stat(source);
  if (!info.isFile() || info.size <= 0 || info.size > MATERIAL_MAX_SIZE) {
    return null;
  }
  const header = (await readFile(source)).subarray(0, 12);
  const type = RASTER_TYPES.find((item) =>
    matchesImageSignature(item.mime, header),
  );
  if (!type) {
    return null;
  }
  const filename = `${ownerId}-${randomUUID()}${type.extension}`;
  const diskPath = join(ensureUploadDir(MATERIAL_UPLOAD_SUBDIR), filename);
  await copyFile(source, diskPath);
  return {
    url: publicUploadUrl(MATERIAL_UPLOAD_SUBDIR, filename),
    diskPath,
  };
}
