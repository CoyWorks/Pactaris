-- Item-attached automations are part of the item, so they are not charged to
-- the standalone automation allowance. Item and rule are created atomically.
ALTER TABLE pactaris.automation_rules
 ADD COLUMN attached_kind text,
 ADD COLUMN attached_id uuid,
 ADD CONSTRAINT automation_rules_attached_pair CHECK ((attached_kind IS NULL)=(attached_id IS NULL)),
 ADD CONSTRAINT automation_rules_attached_kind CHECK (attached_kind IS NULL OR attached_kind IN ('task','partnerTask','partnerSeries','personalSeries','habit','routine'));
CREATE UNIQUE INDEX automation_rules_one_attachment ON pactaris.automation_rules(household_id,attached_kind,attached_id)
 WHERE attached_kind IS NOT NULL;

CREATE OR REPLACE FUNCTION pactaris.automation_within_plan(target uuid,rule uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT coalesce((SELECT r.attached_kind IS NOT NULL OR
   (SELECT count(*) FROM pactaris.automation_rules x WHERE x.household_id=target AND x.state='active' AND x.owner_id=r.owner_id AND x.attached_kind IS NULL
    AND (x.created_at,x.id)<=(r.created_at,r.id))<=pactaris.plan_limit(target,'automation.rules.max')
  FROM pactaris.automation_rules r WHERE r.household_id=target AND r.id=rule),false)
$$;
REVOKE ALL ON FUNCTION pactaris.automation_within_plan(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.plan_limit(target uuid,key text) RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE raw text;task_cap integer;
BEGIN
 SELECT capabilities->>key,CASE WHEN capabilities->>'oneoff.open.max'~'^[0-9]{1,5}$' THEN (capabilities->>'oneoff.open.max')::integer END
  INTO raw,task_cap FROM pactaris.household_entitlements WHERE household_id=target;
 IF raw~'^[0-9]{1,5}$' AND NOT (key='automation.rules.max' AND raw::integer=2) THEN RETURN raw::integer; END IF;
 -- Existing households may have received the former Free fallback (2) before
 -- automation.rules.max was included in their signed plan snapshot. Derive the
 -- current automation tier from another existing capability in that snapshot.
 IF key='automation.rules.max' THEN
  IF task_cap>=150 THEN RETURN 50; ELSIF task_cap>=40 THEN RETURN 10; ELSE RETURN 5; END IF;
 END IF;
 RETURN CASE key WHEN 'members.active.max' THEN 4 WHEN 'oneoff.open.max' THEN 10 WHEN 'series.active.max' THEN 3
  WHEN 'habits.assigned.max' THEN 3 WHEN 'routines.active.max' THEN 3 WHEN 'plan.horizon.days' THEN 14
  WHEN 'catalog.rewards.max' THEN 5 WHEN 'catalog.punishments.max' THEN 5 WHEN 'shop.items.max' THEN 5
  WHEN 'automation.rules.max' THEN 5 WHEN 'history.days' THEN 30 ELSE 0 END;
END $$;
REVOKE ALL ON FUNCTION pactaris.plan_limit(uuid,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.automation_json(r pactaris.automation_rules,viewer uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT jsonb_build_object('ruleId',r.id,'version',r.version::text,'state',r.state,'mine',r.owner_id=viewer,
  'ownerId',r.owner_id,'ownerName',(SELECT display_name FROM pactaris.memberships WHERE household_id=r.household_id AND id=r.owner_id),
  'subjectId',r.subject_id,'subjectName',(SELECT display_name FROM pactaris.memberships WHERE household_id=r.household_id AND id=r.subject_id),
  'planPaused',r.state='active' AND NOT pactaris.automation_within_plan(r.household_id,r.id),
  'attachedTo',CASE WHEN r.attached_kind IS NULL THEN NULL ELSE jsonb_build_object('kind',r.attached_kind,'id',r.attached_id) END,
  'fields',jsonb_build_object('name',r.name,'subjectId',r.subject_id,'trigger',r.trigger_kind,'resourceId',r.resource_id,'threshold',r.threshold,'windowDays',r.window_days,
   'action',r.action_kind,'points',r.action_points,'title',r.action_title,'description',r.action_description,'dailyLimit',r.daily_limit),
  'resourceTitle',pactaris.automation_resource_title(r.household_id,r.trigger_kind,r.resource_id),
  'runs',(SELECT coalesce(jsonb_agg(jsonb_build_object('outcome',u.outcome,'at',to_char(u.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     'points',(u.detail->>'points')::integer) ORDER BY u.at DESC),'[]'::jsonb)
   FROM (SELECT * FROM pactaris.automation_runs WHERE household_id=r.household_id AND rule_id=r.id AND outcome<>'counted' ORDER BY at DESC LIMIT 5) u))
$$;
REVOKE ALL ON FUNCTION pactaris.automation_json(pactaris.automation_rules,uuid) FROM PUBLIC;

-- A notice attached by the creator of a task is an item-level reminder; it
-- does not grant any outcome authority. Mutating actions still require the
-- current outcomes right on every run.
CREATE OR REPLACE FUNCTION pactaris.automation_apply(r pactaris.automation_rules,e pactaris.automation_events) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE h pactaris.households;counted integer;detail jsonb:='{}';blocked text;op uuid;
BEGIN
 SELECT count(*) INTO counted FROM pactaris.automation_events x WHERE x.household_id=e.household_id AND x.kind=r.trigger_kind AND x.subject_id=r.subject_id
  AND (r.resource_id IS NULL OR r.resource_id IN (x.resource_id,x.parent_id)) AND x.occurred_at>=r.counting_since
  AND x.occurred_at>e.occurred_at-make_interval(days=>r.window_days) AND x.id<=e.id;
 IF counted<r.threshold THEN RETURN 'counted'; END IF;
 SELECT * INTO h FROM pactaris.households WHERE id=r.household_id;
 IF NOT pactaris.automation_within_plan(r.household_id,r.id) THEN RETURN 'plan'; END IF;
 IF (SELECT count(*) FROM pactaris.automation_runs WHERE household_id=r.household_id AND rule_id=r.id AND outcome='applied' AND at>now()-interval '1 day')>=r.daily_limit THEN RETURN 'dailyLimit'; END IF;
 IF h.status<>'active' OR EXISTS(SELECT 1 FROM pactaris.memberships m WHERE m.household_id=r.household_id AND m.id IN (r.owner_id,r.subject_id) AND (m.status<>'active' OR m.safety_paused)) THEN RETURN 'paused'; END IF;
 IF r.owner_id<>r.subject_id AND r.attached_kind IS NOT NULL AND r.action_kind='notice' THEN
  IF r.attached_kind IN ('partnerTask','partnerSeries','habit') AND NOT pactaris.authority_area(r.household_id,r.owner_id,r.subject_id,'tasks') THEN RETURN 'noRight'; END IF;
 ELSIF r.owner_id<>r.subject_id AND NOT pactaris.authority_area(r.household_id,r.owner_id,r.subject_id,'outcomes') THEN RETURN 'noRight'; END IF;
 IF r.action_kind IN ('pointsAdd','pointsTake') AND NOT h.points_enabled THEN RETURN 'pointsOff'; END IF;
 blocked=CASE r.action_kind WHEN 'pointsAdd' THEN 'reward' WHEN 'notice' THEN NULL ELSE 'consequence' END;
 IF blocked IS NOT NULL AND EXISTS(SELECT 1 FROM pactaris.personal_limits l WHERE l.household_id=r.household_id AND l.membership_id=r.subject_id
  AND coalesce(l.limits->'blockedActivities','[]'::jsonb)?blocked) THEN RETURN 'blocked'; END IF;
 op=gen_random_uuid();
 IF r.action_kind IN ('pointsAdd','pointsTake') THEN
  INSERT INTO pactaris.point_adjustments(household_id,id,recipient_id,issuer_id,points,reason)
   VALUES(r.household_id,op,r.subject_id,r.owner_id,CASE WHEN r.action_kind='pointsAdd' THEN r.action_points ELSE -r.action_points END,left(r.name,200));
  detail=jsonb_build_object('points',CASE WHEN r.action_kind='pointsAdd' THEN r.action_points ELSE -r.action_points END);
 ELSIF r.action_kind='punishment' THEN
  IF NOT pactaris.authority_punish(r.household_id,r.owner_id,r.subject_id,op,r.action_title,r.action_description,NULL) THEN RETURN 'noRight'; END IF;
  detail=jsonb_build_object('taskId',op);
 ELSE PERFORM pactaris.notice(r.household_id,r.owner_id,NULL::uuid,'automation',r.id);
 END IF;
 UPDATE pactaris.automation_rules SET counting_since=e.occurred_at+interval '1 microsecond' WHERE household_id=r.household_id AND id=r.id;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(r.household_id,gen_random_uuid(),NULL,'automation.applied',r.id,jsonb_build_object('action',r.action_kind,'eventId',e.id));
 RETURN 'applied'||detail::text;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_apply(pactaris.automation_rules,pactaris.automation_events) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.automation_save(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;r pactaris.automation_rules;f jsonb;rid uuid;h pactaris.households;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);f=body->'fields';
 SELECT * INTO h FROM pactaris.households WHERE id=target;
 IF h.status<>'active' OR m.safety_paused THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.paused'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 PERFORM pactaris.automation_check(target,m,f);
 IF body->>'ruleId' IS NULL THEN
  rid=(body->>'operationId')::uuid;
  IF EXISTS(SELECT 1 FROM pactaris.automation_rules WHERE household_id=target AND id=rid) THEN
   IF NOT EXISTS(SELECT 1 FROM pactaris.automation_rules WHERE household_id=target AND id=rid AND owner_id=m.id) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
   RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','applied','ruleId',rid);
  END IF;
  IF (SELECT count(*) FROM pactaris.automation_rules WHERE household_id=target AND owner_id=m.id AND state='active' AND attached_kind IS NULL)>=pactaris.plan_limit(target,'automation.rules.max') THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='plan.limit'; END IF;
  INSERT INTO pactaris.automation_rules(household_id,id,owner_id,subject_id,name,trigger_kind,resource_id,threshold,window_days,action_kind,action_points,action_title,action_description,daily_limit)
   VALUES(target,rid,m.id,(f->>'subjectId')::uuid,f->>'name',f->>'trigger',(f->>'resourceId')::uuid,(f->>'threshold')::integer,(f->>'windowDays')::integer,
    f->>'action',(f->>'points')::integer,f->>'title',coalesce(f->>'description',''),(f->>'dailyLimit')::integer);
 ELSE
  SELECT * INTO r FROM pactaris.automation_rules WHERE household_id=target AND id=(body->>'ruleId')::uuid FOR UPDATE;
  IF NOT FOUND OR r.owner_id<>m.id OR r.attached_kind IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  IF r.version::text IS DISTINCT FROM body->>'version' OR r.state='archived' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
  rid=r.id;
  UPDATE pactaris.automation_rules SET subject_id=(f->>'subjectId')::uuid,name=f->>'name',trigger_kind=f->>'trigger',resource_id=(f->>'resourceId')::uuid,
   threshold=(f->>'threshold')::integer,window_days=(f->>'windowDays')::integer,action_kind=f->>'action',action_points=(f->>'points')::integer,
   action_title=f->>'title',action_description=coalesce(f->>'description',''),daily_limit=(f->>'dailyLimit')::integer,
   version=version+1,counting_since=statement_timestamp() WHERE household_id=target AND id=rid;
 END IF;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationSave',rid,jsonb_build_object('operationId',body->>'operationId'));
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','applied','ruleId',rid);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_save(uuid,uuid,uuid,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.automation_state(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;r pactaris.automation_rules;next text;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);next=body->>'state';
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 SELECT * INTO r FROM pactaris.automation_rules WHERE household_id=target AND id=(body->>'ruleId')::uuid FOR UPDATE;
 IF NOT FOUND OR r.owner_id<>m.id THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 IF r.version::text IS DISTINCT FROM body->>'version' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
 IF next NOT IN ('active','paused','archived') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF next='active' AND r.state<>'active' AND r.attached_kind IS NULL AND
  (SELECT count(*) FROM pactaris.automation_rules WHERE household_id=target AND owner_id=m.id AND state='active' AND attached_kind IS NULL)>=pactaris.plan_limit(target,'automation.rules.max') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='plan.limit'; END IF;
 UPDATE pactaris.automation_rules SET state=next,version=version+1,counting_since=CASE WHEN next='active' AND r.state<>'active' THEN statement_timestamp() ELSE counting_since END
  WHERE household_id=target AND id=r.id;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationState',r.id,jsonb_build_object('state',next,'operationId',body->>'operationId'));
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','applied','ruleId',r.id);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_state(uuid,uuid,uuid,jsonb) FROM PUBLIC;

-- The caller passes only the parent's kind/id and action settings. Ownership,
-- subject, title, and trigger scope are derived from the newly-created parent.
CREATE FUNCTION pactaris.automation_attach(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;owner_id uuid;subject_id uuid;item_title text;trig text;resource uuid;kind text;item uuid;cfg jsonb;f jsonb;rid uuid;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);kind=body->>'kind';item=(body->>'itemId')::uuid;cfg=body->'automation';
 IF kind NOT IN ('task','partnerTask','partnerSeries','personalSeries','habit','routine') OR item IS NULL
  OR (body->>'operationId')::uuid IS DISTINCT FROM item OR jsonb_typeof(cfg)<>'object' THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 IF kind='task' THEN
  SELECT creator_membership_id,creator_membership_id,title,id INTO owner_id,subject_id,item_title,resource FROM pactaris.tasks WHERE household_id=target AND id=item;
  trig='ownTaskDone';
 ELSIF kind='partnerTask' THEN
  SELECT creator_id,assignee_id,fields->>'title',id INTO owner_id,subject_id,item_title,resource FROM pactaris.partner_tasks WHERE household_id=target AND id=item;
  trig=cfg->>'trigger';
 ELSIF kind='partnerSeries' THEN
  SELECT creator_id,assignee_id,fields->>'title',id INTO owner_id,subject_id,item_title,resource FROM pactaris.task_series WHERE household_id=target AND id=item;
  trig=cfg->>'trigger';
 ELSIF kind='personalSeries' THEN
  SELECT creator_id,creator_id,fields->>'title',id INTO owner_id,subject_id,item_title,resource FROM pactaris.personal_task_series WHERE household_id=target AND id=item;
  trig='ownTaskDone';
 ELSIF kind='habit' THEN
  SELECT holder_id,subject_id,title,id INTO owner_id,subject_id,item_title,resource FROM pactaris.authority_habits WHERE household_id=target AND id=item;
  trig=cfg->>'trigger';
 ELSE
  SELECT creator_membership_id,creator_membership_id,v.fields->>'title',r.id INTO owner_id,subject_id,item_title,resource FROM pactaris.routines r
   JOIN pactaris.routine_revisions v ON v.household_id=r.household_id AND v.routine_id=r.id AND v.revision=r.revision WHERE r.household_id=target AND r.id=item;
  trig='routineDone';
 END IF;
 IF owner_id IS NULL OR owner_id<>m.id OR NOT EXISTS(SELECT 1 FROM pactaris.memberships WHERE household_id=target AND id=subject_id AND status='active') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 IF (kind IN ('partnerTask','partnerSeries') AND trig NOT IN ('taskDone','taskLate')) OR
  (kind='habit' AND trig NOT IN ('habitReached','habitMissed')) OR trig IN ('ownTaskDone','routineDone') AND subject_id<>m.id THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 f=jsonb_build_object('name',left(coalesce(item_title,'Item automation'),80),'subjectId',CASE WHEN cfg->>'action'='notice' THEN m.id ELSE subject_id END,'trigger',trig,'resourceId',NULL,
  'threshold',cfg->'threshold','windowDays',cfg->'windowDays','action',cfg->'action','points',cfg->'points','title',cfg->'title',
  'description',coalesce(cfg->'description','""'::jsonb),'dailyLimit',cfg->'dailyLimit');
 PERFORM pactaris.automation_check(target,m,f);
 IF EXISTS(SELECT 1 FROM pactaris.automation_rules WHERE household_id=target AND attached_kind=kind AND attached_id=item) THEN
  SELECT id INTO rid FROM pactaris.automation_rules WHERE household_id=target AND attached_kind=kind AND attached_id=item AND owner_id=m.id;
  IF rid IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
  RETURN jsonb_build_object('ruleId',rid,'attached',true);
 END IF;
 rid=gen_random_uuid();
 INSERT INTO pactaris.automation_rules(household_id,id,owner_id,subject_id,name,trigger_kind,resource_id,threshold,window_days,action_kind,action_points,action_title,action_description,daily_limit,attached_kind,attached_id)
 VALUES(target,rid,m.id,subject_id,left(coalesce(item_title,'Item automation'),80),trig,resource,(cfg->>'threshold')::integer,(cfg->>'windowDays')::integer,
  cfg->>'action',(cfg->>'points')::integer,cfg->>'title',coalesce(cfg->>'description',''),(cfg->>'dailyLimit')::integer,kind,item);
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationAttach',item,jsonb_build_object('kind',kind,'ruleId',rid));
 RETURN jsonb_build_object('ruleId',rid,'attached',true);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_attach(uuid,uuid,uuid,jsonb) FROM PUBLIC;

