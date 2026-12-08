/** 本地时间与截止时间的纯函数：不碰定时器，也不读配置。 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let format = formatters.get(timezone);
  if (!format) {
    // `h23` 让零点写成 00 而不是 24。
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formatters.set(timezone, format);
  }
  return format;
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** `timezone` 里那一刻的年月日时分。 */
export function localParts(at: number, timezone: string): LocalParts {
  const fields: Record<string, string> = {};
  for (const part of formatterFor(timezone).formatToParts(new Date(at))) {
    if (part.type !== 'literal') fields[part.type] = part.value;
  }
  return {
    year: Number(fields.year),
    month: Number(fields.month),
    day: Number(fields.day),
    hour: Number(fields.hour),
    minute: Number(fields.minute),
  };
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** `26年12月8日23:59`：本地时间，带两位年份。 */
export function formatDue(at: number, timezone: string): string {
  const p = localParts(at, timezone);
  return `${pad2(p.year % 100)}年${p.month}月${p.day}日${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** 距截止还有多久，写成一句话给模型。 */
export function formatRemaining(dueAt: number, now: number): string {
  const diff = dueAt - now;
  if (diff <= 0) return '已截止';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${Math.max(1, minutes)} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days} 天 ${restHours} 小时` : `${days} 天`;
}

/**
 * 把秒、毫秒、`2026-12-08T23:59:00` 这类时间统一成毫秒。
 * 雨课堂的活动行有的给秒（10 位），有的给毫秒（13 位），0 与空值表示没有截止时间。
 */
export function toEpochMs(value: unknown): number | null {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return normalizeNumber(value);
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    if (/^\d+(\.\d+)?$/.test(text)) return normalizeNumber(Number(text));
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeNumber(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
}
