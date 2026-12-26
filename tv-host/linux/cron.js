'use strict';

// Five-field cron expressions in the computer's local time, for the reboot
// schedule: lists, ranges, steps and English month and weekday names.
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const FIELDS = [[0, 59], [0, 23], [1, 31], [1, 12, MONTHS, 1], [0, 7, DAYS, 0]];

function parseField(text, [min, max, names, first]) {
  const number = part => {
    const named = names ? names.indexOf(part.toUpperCase()) : -1;
    const value = named >= 0 ? named + first : /^\d{1,2}$/.test(part) ? Number(part) : NaN;
    return value >= min && value <= max ? value : NaN;
  };
  const values = new Set();
  for (const part of text.split(',')) {
    const match = /^(?:([*?])|([^-/]+)(?:-([^-/]+))?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) return null;
    const [, any, from, to, step] = match;
    const start = any ? min : number(from);
    const end = any ? max : to === undefined ? (step ? max : start) : number(to);
    const by = step === undefined ? 1 : Number(step);
    if (!(start <= end) || by < 1) return null;
    for (let value = start; value <= end; value += by) values.add(value);
  }
  return { wildcard: /^[*?]/.test(text), values };
}

// A restart loses all in-memory history. Check whether this local minute
// already occurred with the previous UTC offset, even after a fresh boot.
// The clocks can move by half an hour (e.g. Lord Howe Island).
function repeatedMinute(date) {
  const time = date.getTime();
  const previous = new Date(time - 24 * 60 * 60000).getTimezoneOffset();
  const shift = date.getTimezoneOffset() - previous;
  return shift > 0 && new Date(time - shift * 60000).getTimezoneOffset() === previous;
}

// Returns matches(date) for the minute of `date`, or null when `text` is not a
// valid expression.
function parseCron(text) {
  const parts = String(text).trim().split(/\s+/);
  if (parts.length !== FIELDS.length) return null;
  const fields = parts.map((part, index) => parseField(part, FIELDS[index]));
  if (fields.includes(null)) return null;
  const [minute, hour, day, month, weekday] = fields;
  if (weekday.values.has(7)) weekday.values.add(0); // Sunday has two numbers.
  return date => {
    if (!minute.values.has(date.getMinutes()) || !hour.values.has(date.getHours()) || !month.values.has(date.getMonth() + 1)) return false;
    if (repeatedMinute(date)) return false;
    const onDay = day.values.has(date.getDate()), onWeekday = weekday.values.has(date.getDay());
    // Linux cron checks for a leading wildcard even when it has a step.
    return day.wildcard || weekday.wildcard ? onDay && onWeekday : onDay || onWeekday;
  };
}

// "04:30" from an older config becomes a daily expression.
function cronFromTime(time) {
  const match = typeof time === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return match ? `${Number(match[2])} ${Number(match[1])} * * *` : null;
}

module.exports = { cronFromTime, parseCron };
