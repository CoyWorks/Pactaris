import React from 'react';
import {createTranslator} from '../../../packages/i18n/index.js';
type Part = 'morning' | 'afternoon' | 'evening';
/** Morning until noon, afternoon until six, evening after that, in the dynamic's time zone. */
export function partOfDay(now: Date, timeZone: string): Part {
  const hour = Number(new Intl.DateTimeFormat('en-GB', {hour: 'numeric', hourCycle: 'h23', timeZone}).format(now));
  return hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 18 ? 'afternoon' : 'evening';
}
/** Today's heading: a greeting with the person's name in this dynamic, and the date below it. */
export function TodayHeader({
  name,
  language,
  format,
  timeZone,
}: {
  name: string;
  language: string;
  format: string;
  timeZone: string;
}) {
  const t = createTranslator(language),
    now = new Date(),
    part = partOfDay(now, timeZone),
    clean = name.trim();
  return (
    <div className="today-header">
      <h1>{clean ? t('today.greetingNamed', {part, name: clean}) : t('today.greeting', {part})}</h1>
      <p className="muted">
        {new Intl.DateTimeFormat(format, {weekday: 'long', day: 'numeric', month: 'long', timeZone}).format(now)}
      </p>
    </div>
  );
}
