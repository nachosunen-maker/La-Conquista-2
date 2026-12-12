#!/usr/bin/env node
/**
 * Genera las miniaturas que usa la interfaz desde las imágenes originales.
 *
 * Originales:  public/assets/game/{buildings,units,civilizations}/*.webp (~71 MB)
 * Miniaturas:  public/assets/game/thumbs/{buildings,units,civilizations}/*.webp
 *              (máx. 512px, calidad 82, ~7 MB; están en .gitignore y se
 *              regeneran solas con `predev` / `prebuild`)
 *
 * Uso: node scripts/makeGameThumbs.mjs   (o `npm run thumbs`)
 */
import { readdir, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'public',
  'assets',
  'game',
);
const folders = ['buildings', 'units', 'civilizations'];

let count = 0;
let generated = 0;
let totalBytes = 0;

for (const folder of folders) {
  const sourceDir = path.join(root, folder);
  const thumbDir = path.join(root, 'thumbs', folder);
  await mkdir(thumbDir, { recursive: true });

  let entries;
  try {
    entries = await readdir(sourceDir);
  } catch {
    console.warn(`Sin carpeta ${sourceDir}; se omite.`);
    continue;
  }

  for (const entry of entries.filter((name) => name.endsWith('.webp'))) {
    const source = path.join(sourceDir, entry);
    const dest = path.join(thumbDir, entry);
    count += 1;

    const [sourceStat, destStat] = await Promise.all([
      stat(source),
      stat(dest).catch(() => null),
    ]);
    if (!destStat || destStat.mtimeMs < sourceStat.mtimeMs) {
      await sharp(source)
        .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toFile(dest);
      generated += 1;
    }
    totalBytes += (await stat(dest)).size;
  }
}

console.log(
  `Miniaturas del juego: ${count} en total, ${generated} generadas, ${(totalBytes / 1024 / 1024).toFixed(1)} MB`,
);
