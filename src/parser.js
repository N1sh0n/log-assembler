const HEADER_REGEX =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) (INFO|WARN|ERROR) (.*)$/;

function isHeader(line) {
  const match = line.match(HEADER_REGEX);

  if (!match) {
    return null;
  }

  const timestamp = match[1];

  const date = new Date(timestamp);
const [year, month, day] = timestamp.split('T')[0].split('-').map(Number);

if (
  Number.isNaN(date.getTime()) ||
  date.getUTCFullYear() !== year ||
  date.getUTCMonth() + 1 !== month ||
  date.getUTCDate() !== day
) {
  return null;
}

  return {
    timestamp,
    level: match[2],
    message: match[3]
  };
}

function parseLog(content) {
  let lines = content.length === 0 ? [] : content.split(/\r\n|\n|\r/);

  // Убираем только техническую пустую строку после последнего LF.
  if (content.endsWith('\n') || content.endsWith('\r')) {
    lines.pop();
  }

  const events = [];
  const orphanLines = [];

  let current = null;

  function finishCurrent(nextLineNumber) {
    if (!current) {
      return;
    }

    events.push({
      timestamp: current.timestamp,
      level: current.level,
      message: current.lines.join('\n'),
      lineStart: current.lineStart,
      lineEnd: nextLineNumber
    });

    current = null;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNumber = i + 1;
    const header = isHeader(line);

    if (header) {
      finishCurrent(lineNumber);

      current = {
        timestamp: header.timestamp,
        level: header.level,
        lines: [header.message],
        lineStart: lineNumber
      };

      continue;
    }

    if (!current) {
      orphanLines.push({
        lineNumber,
        text: line
      });

      continue;
    }

    if (current.lines.length >= 10000) {
      throw new Error(
        `Message starting at line ${current.lineStart} exceeds 10000 lines`
      );
    }

    current.lines.push(line);
  }

  // Обязательно завершаем последнее сообщение при EOF.
  finishCurrent(lines.length + 1);

  const report = {
    totalMessages: events.length,
    orphanLines: orphanLines.length,
    levels: {
      INFO: events.filter(e => e.level === 'INFO').length,
      WARN: events.filter(e => e.level === 'WARN').length,
      ERROR: events.filter(e => e.level === 'ERROR').length
    }
  };

  return {
    events,
    orphanLines,
    report
  };
}

module.exports = {
  parseLog
};
