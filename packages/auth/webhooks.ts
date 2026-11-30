import {uuid} from './delegation.js';
export type WebhookDestination={id:string;name:string;origin:string;ownerId:string;mine:boolean;consented:boolean};
export type WebhookDelivery={id:string;destinationId:string;ruleId:string;state:string;attempts:number;httpStatus:number|null;createdAt:string};
export type WebhookListing={destinations:WebhookDestination[];deliveries:WebhookDelivery[]};
export function validWebhookId(v:unknown):v is string{return uuid(v);}
export function validWebhookReference(v:unknown):v is string{return typeof v==='string'&&v===v.trim()&&v.length<=120&&!/[\u0000-\u001f\u007f]/.test(v);}
export function webhookListing(v:unknown):WebhookListing{
 const x=v as WebhookListing;
 if(!x||!Array.isArray(x.destinations)||x.destinations.length>100||!Array.isArray(x.deliveries)||x.deliveries.length>50)throw Error('routing.response');
 for(const d of x.destinations)if(!uuid(d.id)||!uuid(d.ownerId)||typeof d.name!=='string'||d.name.length>80||typeof d.origin!=='string'||!d.origin.startsWith('https://')||typeof d.mine!=='boolean'||typeof d.consented!=='boolean')throw Error('routing.response');
 for(const d of x.deliveries)if(!uuid(d.id)||!uuid(d.ruleId)||!uuid(d.destinationId)||!['pending','sending','delivered','failed','cancelled'].includes(d.state)||!Number.isInteger(d.attempts)||d.attempts<0||d.attempts>5||(d.httpStatus!==null&&(!Number.isInteger(d.httpStatus)||d.httpStatus<100||d.httpStatus>599))||!Number.isFinite(Date.parse(d.createdAt)))throw Error('routing.response');
 return x;
}
