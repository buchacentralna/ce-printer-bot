import fs from 'node:fs';
import path from 'node:path';

import { convertToPDF, generatePreview, getPdfPageCount } from './pdfUtils.js'; // твої утиліти для конвертації та превʼю
import { detectPdfIsGrayscale } from './processor.js';

/**
 * validateFile
 * Основна функція валідації файлу, конвертації в PDF A4 та підготовки повідомлення з кнопками.
 *
 * @param {Buffer} fileBuffer - вхідний файл
 * @param {string} fileName - назва файлу
 * @returns {Promise<object>} - об'єкт з даними для відправки користувачу
 */
export async function validateFile(fileBuffer, fileName) {
  // 1. Конвертація в PDF A4
  const pdfBuffer = await convertToPDF(fileBuffer, { fileName });

  // 2. Паралельно: превʼю, кількість сторінок, автодетекція кольору
  const [previewBuffer, numPages, isGrayscale] = await Promise.all([
    generatePreview(pdfBuffer),
    getPdfPageCount(pdfBuffer),
    detectPdfIsGrayscale(pdfBuffer),
  ]);

  const basicParams = {
    pages: numPages,
    isGrayscale,
  };

  return {
    pdf: pdfBuffer,
    preview: previewBuffer,
    basicParams
  };
}

