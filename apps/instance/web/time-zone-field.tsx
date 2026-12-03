import React, {useMemo} from 'react';
import {createTranslator, type MessageKey} from '../../../packages/i18n/index.js';
import {zoneChoices} from './presentation-options.js';

export function TimeZoneField({
  language,
  value,
  onChange,
  disabled,
  label,
}: {
  language: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  label: MessageKey;
}) {
  const t = createTranslator(language);
  const zones = useMemo(() => zoneChoices(value, new Date(), t('catalog.separator')), [value, language]); // eslint-disable-line react-hooks/exhaustive-deps -- t depends only on language
  if (!('supportedValuesOf' in Intl))
    return (
      <label>
        {t(label)}
        <input
          required
          maxLength={100}
          disabled={disabled}
          value={value}
          onChange={event => onChange(event.target.value)}
        />
      </label>
    );
  return (
    <label>
      {t(label)}
      <select required disabled={disabled} value={value} onChange={event => onChange(event.target.value)}>
        {zones.map(group => (
          <optgroup key={group.region} label={group.region}>
            {group.choices.map(item => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}
