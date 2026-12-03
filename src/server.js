
const express = require('express');
const multer = require('multer');
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const db = require('./database');
const packageInfo = require('../package.json');

const app = express();
const PORT = 3000;

const TOPIC = '45';
const VERSION = packageInfo.version || '1.0.0';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 10
  }
});

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

function formatError(code, message) {
  return { code, message };
}

function formatJob(job) {
  return {
    id: job.id,
    state: job.status,
    createdAt: job.created_at,
    startedAt: job.started_at,
    finishedAt: job.finished_at,
    error: job.error
      ? formatError('processing_failed', job.error)
      : null
  };
}

// Проверка состояния API
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    version: VERSION,
    topic: TOPIC
  });
});

// Список заданий
app.get('/api/jobs', (req, res) => {
  const rows = db.prepare(`
    SELECT id, status, created_at, started_at,
           finished_at, error
    FROM jobs
    ORDER BY created_at DESC
    LIMIT 100
  `).all();

  res.json({
    jobs: rows.map(formatJob)
  });
});

// Информация об одном задании
app.get('/api/jobs/:id', async (req, res, next) => {
  try {
    const job = db.prepare(`
      SELECT id, status, created_at, started_at,
             finished_at, error, output_dir
      FROM jobs
      WHERE id = ?
    `).get(req.params.id);

    if (!job) {
      return res.status(404).json({
        error: formatError('job_not_found', 'Задание не найдено')
      });
    }

    const response = formatJob(job);
    response.results = [];

    if (job.status === 'succeeded') {
      const allowedFiles = [
        'events.jsonl',
        'parse-report.json'
      ];

      for (const name of allowedFiles) {
        const filePath = path.join(job.output_dir, name);

        try {
          const info = await fs.stat(filePath);

          if (info.isFile()) {
            response.results.push({
              name,
              size: info.size,
              url: `/api/jobs/${encodeURIComponent(job.id)}/results/${encodeURIComponent(name)}`
            });
          }
        } catch (error) {
          if (error.code !== 'ENOENT') {
            throw error;
          }
        }
      }
    }

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// Приём нового задания
app.post('/api/jobs', upload.array('files', 10), async (req, res, next) => {
  let jobDir;

  try {
    // Проверяем параметры задания
    let params = {};

    if (req.body?.params !== undefined) {
      try {
        params = JSON.parse(req.body?.params);
      } catch {
        return res.status(400).json({
          error: formatError(
            'invalid_params',
            'Параметр params должен содержать корректный JSON'
          )
        });
      }

      if (
        params === null ||
        typeof params !== 'object' ||
        Array.isArray(params)
      ) {
        return res.status(400).json({
          error: formatError(
            'invalid_params',
            'Параметр params должен быть JSON-объектом'
          )
        });
      }
      if (Object.keys(params).length > 0) {
  return res.status(400).json({
    error: formatError(
      'invalid_params',
      'Переданы неизвестные параметры задания'
    )
  });
}
    }

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({
        error: formatError(
          'no_files',
          'Загрузите хотя бы один файл'
        )
      });
    }

    const totalSize = req.files.reduce(
      (sum, file) => sum + file.size,
      0
    );

    if (totalSize > 50 * 1024 * 1024) {
      return res.status(413).json({
        error: formatError(
          'total_size_limit',
          'Общий размер файлов превышает 50 MiB'
        )
      });
    }

    const id = crypto.randomUUID();

    jobDir = path.join(__dirname, '..', 'uploads', id);
    const outputDir = path.join(__dirname, '..', 'results', id);

    await fs.mkdir(jobDir, { recursive: true });

    for (let i = 0; i < req.files.length; i++) {
      const filePath = path.join(jobDir, `file-${i + 1}.log`);
      await fs.writeFile(filePath, req.files[i].buffer);
    }

    const originalNames = req.files.map(file => file.originalname);

    db.prepare(`
      INSERT INTO jobs (
        id, status, original_name, input_path,
        output_dir, created_at
      )
      VALUES (?, 'queued', ?, ?, ?, ?)
    `).run(
      id,
      JSON.stringify(originalNames),
      jobDir,
      outputDir,
      new Date().toISOString()
    );

    res.status(202).json({
      id,
      state: 'queued'
    });

  } catch (error) {
    if (jobDir) {
      await fs.rm(jobDir, {
        recursive: true,
        force: true
      }).catch(() => {});
    }

    next(error);
  }
});

// Скачивание результата
app.get('/api/jobs/:id/results/:name', async (req, res) => {
  const { id, name } = req.params;

  const allowedFiles = [
    'events.jsonl',
    'parse-report.json'
  ];

  if (!allowedFiles.includes(name)) {
    return res.status(400).json({
      error: formatError(
        'invalid_result_name',
        'Недопустимое имя файла'
      )
    });
  }

  const job = db.prepare(`
    SELECT status, output_dir
    FROM jobs
    WHERE id = ?
  `).get(id);

  if (!job) {
    return res.status(404).json({
      error: formatError('job_not_found', 'Задание не найдено')
    });
  }

  if (job.status !== 'succeeded') {
    return res.status(409).json({
      error: formatError(
        'result_not_ready',
        'Результаты ещё не готовы'
      )
    });
  }

  const filePath = path.join(job.output_dir, name);

  try {
    await fs.access(filePath);
    return res.download(filePath, name);
  } catch {
    return res.status(404).json({
      error: formatError(
        'result_not_found',
        'Файл результата не найден'
      )
    });
  }
});

// Обработка ошибок
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const tooLarge = err.code === 'LIMIT_FILE_SIZE';

    return res.status(tooLarge ? 413 : 400).json({
      error: formatError(
        tooLarge ? 'file_size_limit' : 'upload_error',
        tooLarge
          ? 'Файл превышает 10 MiB'
          : 'Ошибка загрузки: ' + err.message
      )
    });
  }

  console.error(err);

  res.status(500).json({
    error: formatError(
      'internal_error',
      'Внутренняя ошибка сервера'
    )
  });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`API server started on port ${PORT}`);
});
