import React from 'react';
import {createTranslator} from '../../../packages/i18n/index.js';
const radius = 24,
  circumference = 2 * Math.PI * radius;
/**
 * A habit's progress in its current period: the ring fills towards the goal and the count sits in the middle.
 * An "at most" habit that went over its limit is drawn in the warning colour. `label` is the full sentence
 * for screen readers ("3 of 6", "1 of at most 2").
 */
export function ProgressRing({
  count,
  target,
  over,
  label,
  language,
}: {
  count: number;
  target: number;
  over?: boolean;
  label: string;
  language: string;
}) {
  const t = createTranslator(language);
  const share = Math.max(0, Math.min(1, count / Math.max(1, target)));
  return (
    <span className={'ring' + (over ? ' over' : share >= 1 ? ' full' : '')} role="img" aria-label={label}>
      <svg viewBox="0 0 56 56" aria-hidden="true">
        <circle className="ring-track" cx="28" cy="28" r={radius} />
        <circle
          className="ring-fill"
          cx="28"
          cy="28"
          r={radius}
          strokeDasharray={`${share * circumference} ${circumference}`}
        />
      </svg>
      <span className="ring-count" aria-hidden="true">
        {t('today.ringCount', {count, target})}
      </span>
    </span>
  );
}
