import React from 'react';
import {createTranslator} from '../../../packages/i18n/index.js';
import {defaultItemCondition,type ItemCondition} from '../../../packages/auth/automation.js';
import {WholeNumber} from './whole-number.js';
export function ItemConditionEditor({language,disabled,value,onChange}:{language:string;disabled:boolean;value?:ItemCondition;onChange:(value:ItemCondition)=>void}){
 const t=createTranslator(language),c=value??defaultItemCondition;
 return <fieldset disabled={disabled} className="bare"><legend>{t('automation.condition')}</legend>
  <p className="muted">{t('automation.conditionHelp')}</p>
  <label>{t('automation.condition')}<select value={c.operator} onChange={e=>onChange({...c,operator:e.target.value as ItemCondition['operator']})}>
   <option value="always">{t('automation.conditionAlways')}</option><option value="&lt;">{t('automation.conditionLess')}</option>
   <option value="&gt;">{t('automation.conditionMore')}</option><option value="!">{t('automation.conditionEach')}</option>
  </select></label>
  {c.operator!=='always'&&<>
   <label>{t('automation.conditionBasis')}<select value={c.basis} onChange={e=>onChange({...c,basis:e.target.value as ItemCondition['basis']})}>
    <option value="total">{t('automation.conditionTotal')}</option><option value="missing">{t('automation.conditionMissing')}</option><option value="extra">{t('automation.conditionExtra')}</option>
   </select></label>
   <label>{t(c.operator==='!'?'automation.conditionOffset':'automation.conditionCount')}<WholeNumber min={0} max={1000} value={c.count} onChange={count=>onChange({...c,count})}/></label>
   {c.operator==='!'&&<label>{t('automation.conditionLimit')}<WholeNumber min={1} max={20} value={c.limit} onChange={limit=>onChange({...c,limit})}/></label>}
  </>}
 </fieldset>;
}
