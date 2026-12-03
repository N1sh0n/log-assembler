const fs = require('fs/promises');
const path = require('path');

async function saveResults(result, outputDir) {
  await fs.mkdir(outputDir, { recursive: true });

  const eventsPath = path.join(outputDir, 'events.jsonl');
  const reportPath = path.join(outputDir, 'parse-report.json');

  const eventsContent = result.events
    .map(event => JSON.stringify(event))
    .join('\n');

  await fs.writeFile(
    eventsPath,
    eventsContent ? eventsContent + '\n' : '',
    'utf8'
  );

  await fs.writeFile(
    reportPath,
    JSON.stringify(result.report, null, 2) + '\n',
    'utf8'
  );

  return { eventsPath, reportPath };
}

module.exports = { saveResults };
