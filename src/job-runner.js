
const fs = require('fs/promises');
const path = require('path');
const { TextDecoder } = require('util');

const { parseLog } = require('./parser');
const { saveResults } = require('./output');

async function processJob(job) {
  console.log(`[${job.id}] Начало обработки`);
const testDelay = Number(process.env.TEST_DELAY_MS || 0);

if (testDelay > 0) {
  console.log(`Тестовая задержка: ${testDelay} мс`);
  await new Promise(resolve => setTimeout(resolve, testDelay));
}
  const names = await fs.readdir(job.input_path);

  const files = names
    .filter(name => /^file-\d+\.log$/.test(name))
    .sort((a, b) => {
      const numberA = Number(a.match(/\d+/)[0]);
      const numberB = Number(b.match(/\d+/)[0]);
      return numberA - numberB;
    });

  if (files.length === 0) {
    throw new Error('В задании нет входных файлов');
  }

  const contents = [];

  for (const name of files) {
    const filePath = path.join(job.input_path, name);
    const buffer = await fs.readFile(filePath);
let content;

try {
  content = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
} catch (error) {
  throw new Error(`Файл "${name}" содержит некорректный UTF-8`);
}

contents.push(content);
  }

  let input = '';

  for (const content of contents) {
    if (
      input.length > 0 &&
      !input.endsWith('\n') &&
      !input.endsWith('\r')
    ) {
      input += '\n';
    }

    input += content;
  }

  if (input.trim().length === 0) {
    throw new Error('Входной файл пуст');
  }

  const result = parseLog(input);

  await saveResults(result, job.output_dir);

  console.log(`[${job.id}] Обработка завершена успешно`);
  console.log(`Сообщений: ${result.report.totalMessages}`);

  return {
    totalMessages: result.report.totalMessages
  };
}

process.on('message', async job => {
  try {
    const result = await processJob(job);

    if (process.send) {
      process.send({ success: true, ...result }, () => {
        process.disconnect();
      });
    }
  } catch (error) {
    console.error('Ошибка обработки:', error.message);

    if (process.send) {
      process.send({
        success: false,
        error: error.message
      }, () => {
        process.disconnect();
      });
    }
  }
});
