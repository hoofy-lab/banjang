// All readers normalize to used percentages, epoch milliseconds and minutes.
const minutes = { '5h': 300, daily: 1440, weekly: 10080, monthly: 43200 };

function resetTime(value) {
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)))
    return Number(value) * 1000;
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d(?:T|$)/i.test(value) ? Date.parse(value) : NaN;
}

function windowOf(kind, used, reset, length) {
  if (typeof kind !== 'string' || (kind !== 'custom' && !Object.hasOwn(minutes, kind)))
    throw new Error('Unknown window');
  const duration = length ?? minutes[kind];
  const end = resetTime(reset);
  if (!Number.isFinite(used) || used < 0 || used > 100 || !(end > 0 && end <= 8640000000000000)
      || !Number.isSafeInteger(duration) || duration <= 0 || duration > 144000000000)
    throw new Error('Invalid window');
  return { kind, used, end, duration };
}

export function parseUsage(text, provider, now = Date.now()) {
  const format = provider.usage_format ?? 'tsv';
  if (format === 'json') {
    const { windows } = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!Array.isArray(windows)) throw new Error('Missing windows');
    return windows.map(w => windowOf(w.kind, w.used_percent, w.resets_at, w.window_minutes));
  }
  if (format !== 'tsv') throw new Error('Unknown usage format');
  const filter = new RegExp(provider.usage_filter || '', 'i');
  const windows = [];
  for (const line of text.split(/\r?\n/)) {
    const [pool, label, remaining, reset] = line.split('\t');
    if (!label || !filter.test(pool) || !remaining?.trim()) continue;
    const key = label.trim().toLowerCase();
    const custom = /^(\d+)m$/.exec(key);
    const kind = custom ? 'custom' : key.includes('five hour') ? '5h' : key.includes('weekly') ? 'weekly' : key;
    if (!custom && !Object.hasOwn(minutes, kind)) continue; // headers and unrelated rows
    const percent = remaining.trim().replace(/%$/, '');
    let end = reset?.trim();
    // Legacy probes may omit the reset or print a relative time.
    if ((kind === '5h' || kind === 'weekly') && !Number.isFinite(resetTime(end)))
      end = (now + minutes[kind] * 60000) / 1000;
    windows.push(windowOf(kind, percent ? 100 - Number(percent) : NaN, end,
      custom ? Number(custom[1]) : undefined));
  }
  return windows;
}

export function nativeWindow({ used_percent, resets_at, window_minutes }) {
  const kind = Object.keys(minutes).find(key => minutes[key] === window_minutes) ?? 'custom';
  return windowOf(kind, used_percent, resets_at, window_minutes);
}

const round = n => +n.toFixed(1);
const severity = { final: 0, spare: 1, 'on-track': 2, ahead: 3, wait: 4 };

export function poolPace(name, windows, config, now = Date.now()) {
  if (!windows.length) return { name, state: 'unknown' };
  const rows = windows.map(({ kind, used, end, duration }) => {
    const length = duration * 60000;
    if (end <= now) {
      used = 0;
      end += length * (1 + Math.floor((now - end) / length));
    }
    const left = end - now;
    const target = Math.round(Math.max(0, 1 - left / length) * 100);
    const delta = Math.round(used - target);
    const remain = 100 - used;
    // Keep the weekly grace period proportional on shorter windows.
    const finalHours = (config.finalHours ?? 30) * Math.min(1, duration / minutes.weekly);
    let state = 'on-track';
    if (remain <= 0 || (duration === 300 && remain < (config.fiveHourStopRemaining ?? 10))) state = 'wait';
    else if (left <= finalHours * 3600e3 && remain > 5) state = 'final';
    else if (delta > (config.band ?? 8)) state = 'ahead';
    else if (delta < -(config.band ?? 8)) state = 'spare';
    return { kind, window_minutes: duration, used: Math.round(used), target, delta, state,
      hoursLeft: round(left / 3600e3), resetsAt: new Date(end).toISOString(),
      perDay: round(remain / Math.max(left / 86400e3, 0.04)) };
  });
  rows.sort((a, b) => severity[b.state] - severity[a.state] || b.delta - a.delta);
  const short = rows.find(row => row.window_minutes === 300);
  return { name, ...rows[0], windows: rows, ...(short && { fiveHourUsed: short.used, fiveHourLeft: short.hoursLeft, fiveHourResetsAt: short.resetsAt }) };
}
