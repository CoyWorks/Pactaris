import {readFileSync,statSync} from 'node:fs';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {request} from 'node:https';
import {isIP} from 'node:net';
import type pg from 'pg';
import type {InstanceConfig} from '../../packages/config/index.js';
import {uuid} from '../../packages/auth/delegation.js';
export type WebhookEndpoint={id:string;householdId:string;ownerId:string;name:string;url:string;secret:string};
export function webhookUrl(raw:string):URL{
 const u=new URL(raw);
 if(u.protocol!=='https:'||u.username||u.password||u.hash||(u.port&&u.port!=='443')||raw.length>2048||u.hostname.endsWith('.local')||u.hostname==='localhost'||u.hostname.startsWith('[')||(isIP(u.hostname)&&!publicIPv4(u.hostname)))throw Error('webhook.destination');
 return u;
}
/** IPv4 egress only in v1. Reject private, loopback, link-local, documentation and reserved ranges. */
export function publicIPv4(ip:string):boolean{
 if(isIP(ip)!==4)return false;
 const [a=0,b=0,c=0]=ip.split('.').map(Number);
 return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19)||a===192&&b===0||a===192&&b===2||a===198&&b===51&&c===100||a===203&&b===0&&c===113);
}
export function endpointFingerprint(e:WebhookEndpoint):string{return createHash('sha256').update(JSON.stringify([e.name,e.url,e.secret])).digest('hex');}
export function loadWebhookEndpoints(path?:string):WebhookEndpoint[]{
 if(!path)return [];
 const info=statSync(path);if(!info.isFile()||(info.mode&0o077)!==0)throw Error('webhook.config');
 const x=JSON.parse(readFileSync(path,'utf8')) as {endpoints:WebhookEndpoint[]};
 if(!Array.isArray(x.endpoints)||x.endpoints.length>100)throw Error('webhook.config');
 const seen=new Set<string>();
 for(const e of x.endpoints){if(!uuid(e.id)||!uuid(e.householdId)||!uuid(e.ownerId)||typeof e.name!=='string'||!e.name.trim()||e.name.length>80||typeof e.url!=='string'||typeof e.secret!=='string'||!/^[a-f0-9]{64}$/i.test(e.secret)||seen.has(e.id))throw Error('webhook.config');webhookUrl(e.url);seen.add(e.id);}
 return x.endpoints;
}
export function webhookSignature(secret:string,id:string,timestamp:string,body:string):string{return 'v1='+createHmac('sha256',Buffer.from(secret,'hex')).update(timestamp+'.'+id+'.'+body).digest('hex');}
export async function postWebhook(e:WebhookEndpoint,id:string,body:string):Promise<number>{
 const u=webhookUrl(e.url);
 let timer:ReturnType<typeof setTimeout>|undefined;
 const addresses=await Promise.race([lookup(u.hostname,{family:4,all:true}),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('webhook.timeout')),5000);})]).finally(()=>{if(timer)clearTimeout(timer);});
 if(!addresses.length||addresses.some(a=>!publicIPv4(a.address)))throw Error('webhook.destination');
 const address=addresses[0]!.address,ts=String(Math.floor(Date.now()/1000));
 return new Promise((resolve,reject)=>{
  const req=request(u,{method:'POST',agent:false,family:4,servername:u.hostname,lookup:(_host,_options,callback)=>callback(null,address,4),headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),'User-Agent':'Pactaris-Webhook/1','X-Pactaris-Delivery':id,'X-Pactaris-Timestamp':ts,'X-Pactaris-Signature':webhookSignature(e.secret,id,ts,body)}},response=>{const code=response.statusCode??500;response.destroy();resolve(code);});
  const timeout=setTimeout(()=>req.destroy(Error('webhook.timeout')),5000);req.once('close',()=>clearTimeout(timeout));req.once('error',reject);req.end(body);
 });
}
export async function syncWebhookEndpoints(db:Pick<pg.Pool,'query'>|pg.PoolClient,config:Pick<InstanceConfig,'instanceId'|'webhooksFile'>):Promise<WebhookEndpoint[]>{
 const endpoints=loadWebhookEndpoints(config.webhooksFile);
 await db.query('SELECT pactaris.webhook_sync($1,$2)',[config.instanceId,JSON.stringify(endpoints.map(e=>({id:e.id,householdId:e.householdId,ownerId:e.ownerId,name:e.name,origin:new URL(e.url).origin,fingerprint:endpointFingerprint(e)})))]);return endpoints;
}
/** Lease + stable delivery IDs give at-least-once delivery. Receivers deduplicate by ID. */
export async function deliverWebhooks(pool:pg.Pool,config:Pick<InstanceConfig,'instanceId'|'webhooksFile'>,send=postWebhook):Promise<void>{
 const endpoints=await syncWebhookEndpoints(pool,config);
 for(let n=0;n<10;n++){
  const lease=randomUUID(),row=(await pool.query('SELECT pactaris.webhook_claim($1,$2) AS delivery',[config.instanceId,lease])).rows[0]?.delivery as {id:string;destinationId:string;fingerprint:string;payload:unknown}|null;
  if(!row)break;
  const e=endpoints.find(e=>e.id===row.destinationId&&endpointFingerprint(e)===row.fingerprint);let status:number|null=null;
  if(e)try{status=await send(e,row.id,JSON.stringify(row.payload));}catch{/* Store only a generic failure, never URLs, secrets or response bodies. */}
  await pool.query('SELECT pactaris.webhook_finish($1,$2,$3,$4)',[config.instanceId,row.id,lease,status]);
 }
}
