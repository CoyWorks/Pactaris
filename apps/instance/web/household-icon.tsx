import React from 'react';
import {createTranslator, type MessageKey} from '../../../packages/i18n/index.js';
import {
  householdColors,
  householdIcons,
  isHouseholdColor,
  isHouseholdIcon,
  type HouseholdColor,
  type HouseholdIcon,
} from '../../../packages/auth/household-icon.js';

/** Line drawings for the curated symbols (24×24, stroked with currentColor). */
const shapes: Record<HouseholdIcon, React.ReactNode> = {
  key: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l9-9M16 7l3 3M14 9l2 2" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>
  ),
  collar: (
    <>
      <path d="M4 9c0-2 3.6-3 8-3s8 1 8 3-3.6 4-8 4-8-2-8-4z" />
      <path d="M12 13v2" />
      <circle cx="12" cy="18" r="2.5" />
    </>
  ),
  crown: <path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" />,
  heart: <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />,
  flame: <path d="M12 3c1 3 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-3-1-5 1-8.5z" />,
  star: <path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" />,
  moon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  leaf: <path d="M5 19C5 11 10 5 20 5c0 10-6 15-14 15M5 19l8-8" />,
  flower: (
    <>
      <circle cx="12" cy="12" r="2.5" />
      <circle cx="12" cy="6.5" r="3" />
      <circle cx="17.5" cy="12" r="3" />
      <circle cx="12" cy="17.5" r="3" />
      <circle cx="6.5" cy="12" r="3" />
    </>
  ),
  gem: <path d="M6 4h12l3 5-9 11L3 9zM3 9h18M8.5 4L12 9l3.5-5M12 9v11" />,
  chain: <path d="M9.5 14.5l5-5M8 11l-2 2a3.5 3.5 0 0 0 5 5l2-2M16 13l2-2a3.5 3.5 0 0 0-5-5l-2 2" />,
  feather: <path d="M20 4C11 4 6 9 6 18l-2 2M6 18c9 0 14-5 14-14M10 14h5" />,
  mask: (
    <>
      <path d="M3 8c3-1 6-1 9 1 3-2 6-2 9-1 0 5-2 8-5 8-2 0-3-2-4-2s-2 2-4 2c-3 0-5-3-5-8z" />
      <path d="M7 11h2M15 11h2" />
    </>
  ),
  house: <path d="M3 11l9-7 9 7M5 10v10h14V10M10 20v-5h4v5" />,
  butterfly: (
    <path d="M12 8v12M12 10C10 5 4 4 4 8s4 6 8 4M12 10c2-5 8-6 8-2s-4 6-8 4M12 14c-3 0-6 1-5 4s4 1 5-2M12 14c3 0 6 1 5 4s-4 1-5-2" />
  ),
  paw: (
    <>
      <circle cx="8" cy="7.5" r="1.8" />
      <circle cx="16" cy="7.5" r="1.8" />
      <circle cx="4.8" cy="12.5" r="1.6" />
      <circle cx="19.2" cy="12.5" r="1.6" />
      <path d="M12 12c-3 0-5 3.5-5 5.5s2 2 5 1 5 1 5-1-2-5.5-5-5.5z" />
    </>
  ),
  anchor: (
    <>
      <circle cx="12" cy="5" r="2" />
      <path d="M12 7v14M5 13a7 7 0 0 0 14 0M9 10h6" />
    </>
  ),
  candle: (
    <>
      <rect x="9" y="10" width="6" height="11" rx="1" />
      <path d="M12 10V8M12 3c1.2 1.4 1.2 2.6 0 4-1.2-1.4-1.2-2.6 0-4z" />
    </>
  ),
  sparkle: (
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />
  ),
  compass: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M15.5 8.5l-2 5-5 2 2-5z" />
    </>
  ),
};

function Symbol({icon}: {icon: HouseholdIcon}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shapes[icon]}
    </svg>
  );
}

/** The dynamic's mark: its chosen symbol on its colour, or the first letter of its name. */
export function HouseholdMark({
  name,
  icon,
  color,
  size = 'small',
}: {
  name: string;
  icon?: string | null;
  color?: string | null;
  size?: 'small' | 'large';
}) {
  const chosen = isHouseholdIcon(icon) && isHouseholdColor(color);
  return (
    <span
      className={'household-mark ' + size + (chosen ? ' chosen' : '')}
      data-color={chosen ? color : undefined}
      aria-hidden="true"
    >
      {chosen ? <Symbol icon={icon} /> : name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

const colorLabels: Record<HouseholdColor, MessageKey> = {
  lilac: 'householdIcon.color.lilac',
  rose: 'householdIcon.color.rose',
  peach: 'householdIcon.color.peach',
  amber: 'householdIcon.color.amber',
  mint: 'householdIcon.color.mint',
  sky: 'householdIcon.color.sky',
  silver: 'householdIcon.color.silver',
};
const iconLabels: Record<HouseholdIcon, MessageKey> = {
  key: 'householdIcon.key',
  lock: 'householdIcon.lock',
  collar: 'householdIcon.collar',
  crown: 'householdIcon.crown',
  heart: 'householdIcon.heart',
  flame: 'householdIcon.flame',
  star: 'householdIcon.star',
  moon: 'householdIcon.moon',
  sun: 'householdIcon.sun',
  leaf: 'householdIcon.leaf',
  flower: 'householdIcon.flower',
  gem: 'householdIcon.gem',
  chain: 'householdIcon.chain',
  feather: 'householdIcon.feather',
  mask: 'householdIcon.mask',
  house: 'householdIcon.house',
  butterfly: 'householdIcon.butterfly',
  paw: 'householdIcon.paw',
  anchor: 'householdIcon.anchor',
  candle: 'householdIcon.candle',
  sparkle: 'householdIcon.sparkle',
  compass: 'householdIcon.compass',
};

export type IconChoice = {icon: HouseholdIcon | null; iconColor: HouseholdColor | null};

/** Settings field: no icon (the initial) or one symbol, and its colour. */
export function HouseholdIconPicker({
  name,
  value,
  disabled,
  language,
  onChange,
}: {
  name: string;
  value: IconChoice;
  disabled: boolean;
  language: string;
  onChange: (value: IconChoice) => void;
}) {
  const t = createTranslator(language),
    color = value.iconColor ?? 'lilac';
  return (
    <fieldset className="icon-picker" disabled={disabled}>
      <legend>{t('householdIcon.title')}</legend>
      <div className="icon-grid">
        <label className="icon-option" title={t('householdIcon.initial')}>
          <input
            type="radio"
            name="household-icon"
            checked={value.icon === null}
            onChange={() => onChange({icon: null, iconColor: null})}
          />
          <HouseholdMark name={name} />
          <span className="visually-hidden">{t('householdIcon.initial')}</span>
        </label>
        {householdIcons.map(icon => (
          <label className="icon-option" key={icon} title={t(iconLabels[icon])}>
            <input
              type="radio"
              name="household-icon"
              checked={value.icon === icon}
              onChange={() => onChange({icon, iconColor: color})}
            />
            <HouseholdMark name={name} icon={icon} color={color} />
            <span className="visually-hidden">{t(iconLabels[icon])}</span>
          </label>
        ))}
      </div>
      {value.icon !== null && (
        <div className="color-row" role="radiogroup" aria-label={t('householdIcon.colour')}>
          {(Object.keys(householdColors) as HouseholdColor[]).map(option => (
            <label className="color-option" key={option} data-color={option} title={t(colorLabels[option])}>
              <input
                type="radio"
                name="household-icon-color"
                checked={color === option}
                onChange={() => onChange({icon: value.icon, iconColor: option})}
              />
              <span className="visually-hidden">{t(colorLabels[option])}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
