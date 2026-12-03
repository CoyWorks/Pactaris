import React from 'react';
import {createTranslator} from '../../../packages/i18n/index.js';
/** The date of `value` in `timeZone`, as YYYY-MM-DD, for comparing days. */
const day = (value: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {year: 'numeric', month: '2-digit', day: '2-digit', timeZone}).format(value);
/**
 * A short "when" for a timeline: the time for today, the weekday within the next six days, else the date.
 * No due date reads "Any time".
 */
export function TimeMark({
  due,
  format,
  timeZone,
  language,
  now = new Date(),
}: {
  due: string | null | undefined;
  format: string;
  timeZone: string;
  language: string;
  now?: Date;
}) {
  const t = createTranslator(language);
  if (!due) return <span className="when muted">{t('today.anytime')}</span>;
  const at = new Date(due),
    late = at.getTime() < now.getTime(),
    days = Math.round((Date.parse(day(at, timeZone)) - Date.parse(day(now, timeZone))) / 86400000);
  const text =
    days === 0
      ? new Intl.DateTimeFormat(format, {hour: '2-digit', minute: '2-digit', timeZone}).format(at)
      : days > 0 && days < 7
        ? new Intl.DateTimeFormat(format, {weekday: 'short', timeZone}).format(at)
        : new Intl.DateTimeFormat(format, {day: 'numeric', month: 'short', timeZone}).format(at);
  return (
    <time className={'when' + (late ? ' late' : days === 0 ? ' today' : '')} dateTime={due}>
      {text}
    </time>
  );
}
