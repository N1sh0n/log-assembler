
const { fork } = require('child_process');
const path = require('path');

const db = require('./database');

const POLL_INTERVAL = 1000;
const JOB_TIMEOUT = 120000;

const MAX_CONCURRENT_JOBS = Number(
  process.env.MAX_CONCURRENT_JOBS || 1
);

if (
  !Number.isInteger(MAX_CONCURRENT_JOBS) ||
  MAX_CONCURRENT_JOBS < 1 ||
  MAX_CONCURRENT_JOBS > 2
) {
  throw new Error('MAX_CONCURRENT_JOBS должен быть равен 1 или 2');
}

const runnerPath = path.join(__dirname, 'job-runner.js');

let activeJobs = 0;

// При запуске отмечаем прерванные задания.
db.prepare(`
  UPDATE jobs
  SET status = 'failed',
      finished_at = ?,
      error = 'interrupted: worker restarted'
  WHERE status = 'running'
`).run(new Date().toISOString());

function updateJobFailed(jobId, message) {
  db.prepare(`
    UPDATE jobs
    SET status = 'failed',
        finished_at = ?,
        error = ?
    WHERE id = ?
  `).run(new Date().toISOString(), message, jobId);
}

function updateJobSucceeded(jobId) {
  db.prepare(`
    UPDATE jobs
    SET status = 'succeeded',
        finished_at = ?,
        error = NULL
    WHERE id = ?
  `).run(new Date().toISOString(), jobId);
}

function runChildProcess(job) {
  return new Promise((resolve, reject) => {
    const child = fork(runnerPath, [], {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc']
    });

    console.log(
      `[${job.id}] Запущен дочерний процесс PID: ${child.pid}`
    );

    let finished = false;

    const timer = setTimeout(() => {
      if (finished) return;

      finished = true;

      console.error(`[${job.id}] Превышено время обработки`);

      child.kill('SIGTERM');

      reject(new Error('Превышено время обработки: 120 секунд'));
    }, JOB_TIMEOUT);

    function finish(error, result) {
      if (finished) return;

      finished = true;
      clearTimeout(timer);

      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    }

    child.on('message', message => {
      if (!message || message.success !== true) {
        finish(
          new Error(message?.error || 'Ошибка дочернего процесса')
        );
        return;
      }

      finish(null, message);
    });

    child.on('error', error => {
      finish(error);
    });

    child.on('exit', (code, signal) => {
      if (!finished) {
        finish(
          new Error(
            `Дочерний процесс завершился без результата. Код: ${code}, сигнал: ${signal}`
          )
        );
      }
    });

    child.send(job, error => {
      if (error) {
        finish(error);
      }
    });
  });
}

async function processJob(job) {
  console.log(`[${job.id}] Начало обработки`);

  try {
    const result = await runChildProcess(job);

    updateJobSucceeded(job.id);

    console.log(`[${job.id}] Обработка завершена успешно`);
    console.log(`Сообщений: ${result.totalMessages}`);

  } catch (error) {
    console.error(`[${job.id}] Ошибка:`, error.message);

    updateJobFailed(job.id, error.message);
  } finally {
    activeJobs--;
    console.log(
      `Активных заданий: ${activeJobs}/${MAX_CONCURRENT_JOBS}`
    );
  }
}

async function workerLoop() {
  console.log(
    `Worker запущен. Максимум одновременных заданий: ${MAX_CONCURRENT_JOBS}`
  );

  while (true) {
    try {
      while (activeJobs < MAX_CONCURRENT_JOBS) {
        const job = db.prepare(`
          SELECT *
          FROM jobs
          WHERE status = 'queued'
          ORDER BY created_at ASC
          LIMIT 1
        `).get();

        if (!job) {
          break;
        }

        // Атомарно забираем задание из очереди.
        const claimed = db.prepare(`
          UPDATE jobs
          SET status = 'running',
              started_at = ?,
              error = NULL
          WHERE id = ? AND status = 'queued'
        `).run(new Date().toISOString(), job.id);

        if (claimed.changes === 0) {
          continue;
        }

        activeJobs++;

        // Не ожидаем завершения: запускаем следующий процесс.
        processJob(job).catch(error => {
          console.error('Ошибка обработки задания:', error);
        });
      }

    } catch (error) {
      console.error('Ошибка Worker:', error);
    }

    await new Promise(resolve =>
      setTimeout(resolve, POLL_INTERVAL)
    );
  }
}

workerLoop();
