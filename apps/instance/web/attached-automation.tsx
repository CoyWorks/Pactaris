import React from 'react';
import {createTranslator,type MessageKey} from '../../../packages/i18n/index.js';
import type {AttachedAutomationConfig,AutomationAction,AutomationTrigger} from '../../../packages/auth/automation.js';
import {WholeNumber} from './whole-number.js';

export function AttachedAutomationEditor({language,disabled,value,triggers,actions,onChange}:{
 language:string;disabled:boolean;value:AttachedAutomationConfig|null;triggers:readonly AutomationTrigger[];actions:readonly AutomationAction[];
 onChange:(value:AttachedAutomationConfig|null)=>void;
}){
 const t=createTranslator(language);
 const set=<K extends keyof AttachedAutomationConfig,>(key:K,next:AttachedAutomationConfig[K])=>{if(value)onChange({...value,[key]:next});};
 return <fieldset className="bare attached-automation" disabled={disabled}>
  <label className="check"><input type="checkbox" checked={!!value} disabled={!triggers.length||!actions.length} onChange={e=>{
   const trigger=triggers[0],action=actions[0];
   onChange(e.target.checked&&trigger&&action?{
    trigger,threshold:1,windowDays:1,action,points:action==='pointsAdd'||action==='pointsTake'?5:null,
    title:action==='punishment'?'':null,description:'',dailyLimit:3,
   }:null);
  }}/>{t('automation.attachEnable')}</label>
  {value&&<>
   <p className="muted">{t('automation.attachHelp')}</p>
   {triggers.length>1&&<label>{t('automation.when')}<select value={value.trigger} onChange={e=>set('trigger',e.target.value as AutomationTrigger)}>{triggers.map(x=><option key={x} value={x}>{t(`automation.trigger.${x}` as MessageKey)}</option>)}</select></label>}
   <div className="row"><label>{t('automation.times')}<WholeNumber min={1} max={50} value={value.threshold} onChange={n=>set('threshold',n)}/></label>
    <label>{t('automation.withinDays')}<WholeNumber min={1} max={30} value={value.windowDays} onChange={n=>set('windowDays',n)}/></label></div>
   {actions.length>1&&<label>{t('automation.then')}<select value={value.action} onChange={e=>{const action=e.target.value as AutomationAction;onChange({...value,action,points:action==='pointsAdd'||action==='pointsTake'?value.points??5:null,title:action==='punishment'?value.title??'':null,description:action==='punishment'?value.description:''});}}>{actions.map(x=><option key={x} value={x}>{t(`automation.action.${x}` as MessageKey)}</option>)}</select></label>}
   {(value.action==='pointsAdd'||value.action==='pointsTake')&&<label>{t('authority.amount')}<WholeNumber min={1} max={10000} value={value.points??5} onChange={n=>set('points',n)}/></label>}
   {value.action==='punishment'&&<><label>{t('library.title')}<input required maxLength={120} value={value.title??''} onChange={e=>set('title',e.target.value)}/></label><label>{t('library.body')}<textarea maxLength={500} value={value.description} onChange={e=>set('description',e.target.value)}/></label></>}
   <label>{t('automation.dailyLimit')}<WholeNumber min={1} max={20} value={value.dailyLimit} onChange={n=>set('dailyLimit',n)}/></label>
  </>}
 </fieldset>;
}
