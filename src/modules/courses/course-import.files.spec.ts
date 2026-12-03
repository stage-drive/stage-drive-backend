import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { findLocalImage } from './course-import.files';

describe('findLocalImage', () => {
  const root = mkdtempSync(join(tmpdir(), 'pdr-images-'));
  const images = join(root, 'images');
  mkdirSync(images);
  writeFileSync(join(images, 'sign.png'), 'png');
  writeFileSync(join(images, 'mark.webp'), 'webp');
  writeFileSync(join(root, 'secret.txt'), 'secret');

  it('resolves images/... both from the content root and from the images folder', () => {
    expect(findLocalImage(root, 'images/sign.png')).toBe(
      join(images, 'sign.png'),
    );
    expect(findLocalImage(images, 'images/sign.png')).toBe(
      join(images, 'sign.png'),
    );
  });

  it('uses a webp file when Excel still points at the svg name', () => {
    expect(findLocalImage(images, 'images/mark.svg')).toBe(
      join(images, 'mark.webp'),
    );
  });

  it('does not follow a path that leaves the images directory', () => {
    expect(findLocalImage(images, '../secret.txt')).toBeNull();
    expect(findLocalImage(root, '../secret.txt')).toBeNull();
  });
});
