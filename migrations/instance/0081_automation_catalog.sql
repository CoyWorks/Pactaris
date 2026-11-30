-- Catalogue rewards and punishment selection in automations.
ALTER TABLE pactaris.automation_rules
 DROP CONSTRAINT automation_rules_action_kind_check,
 DROP CONSTRAINT automation_rules_check2,
 ADD COLUMN action_catalog_id uuid,
 ADD COLUMN action_catalog_version bigint,
 ADD CONSTRAINT automation_rules_action_kind_check CHECK(action_kind IN ('pointsAdd','pointsTake','punishment','reward','notice')),
 ADD CONSTRAINT automation_rules_check2 CHECK((action_kind IN ('punishment','reward'))=(action_title IS NOT NULL)),
 ADD CONSTRAINT automation_rules_catalog_pair CHECK((action_catalog_id IS NULL)=(action_catalog_version IS NULL)),
 ADD CONSTRAINT automation_rules_catalog_reward CHECK((action_kind='reward')=(action_catalog_id IS NOT NULL)),
 ADD CONSTRAINT automation_rules_catalog_fk FOREIGN KEY(household_id,action_catalog_id,action_catalog_version) REFERENCES pactaris.catalog_versions(household_id,item_id,version);

-- Resolve a current own private reward version, never client-authored terms.
CREATE FUNCTION pactaris.automation_catalog_fields(target uuid,owner_id uuid,f jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE terms jsonb;
BEGIN
 IF f->>'action'<>'reward' THEN
  IF f ? 'catalogSelection' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
  RETURN f;
 END IF;
 IF jsonb_typeof(f->'catalogSelection') IS DISTINCT FROM 'object' OR NOT (f->'catalogSelection') ?& ARRAY['itemId','version']
  OR ((f->'catalogSelection')-ARRAY['itemId','version'])<>'{}'::jsonb THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 SELECT v.fields INTO terms FROM pactaris.catalog_items c JOIN pactaris.catalog_versions v
  ON v.household_id=c.household_id AND v.item_id=c.id AND v.version=c.version
  WHERE c.household_id=target AND c.id=(f->'catalogSelection'->>'itemId')::uuid
   AND c.version=(f->'catalogSelection'->>'version')::bigint AND c.creator_membership_id=owner_id AND c.state='draft'
   AND coalesce(v.fields->>'kind','reward')='reward';
 IF terms IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
 RETURN f||jsonb_build_object('title',terms->>'title','description',terms->>'description','points',NULL);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_catalog_fields(uuid,uuid,jsonb) FROM PUBLIC;
CREATE OR REPLACE FUNCTION pactaris.automation_attach(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;owner_id uuid;subject_id uuid;item_title text;trig text;resource uuid;kind text;item uuid;cfg jsonb;
 action_row jsonb;action_kind text;action_count integer:=0;branch text;missed_count integer;has_missed_schedule boolean:=true;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);
 kind=body->>'kind';item=(body->>'itemId')::uuid;cfg=body->'automation';
 IF kind NOT IN ('task','partnerTask','partnerSeries','personalSeries','habit','routine') OR item IS NULL
  OR (body->>'operationId')::uuid IS DISTINCT FROM item OR coalesce(jsonb_typeof(cfg),'')<>'object'
  OR (cfg-ARRAY['completed','missed'])<>'{}'::jsonb THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF coalesce(jsonb_typeof(cfg->'completed'),'')<>'array' OR coalesce(jsonb_typeof(cfg->'missed'),'')<>'array' THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF jsonb_array_length(cfg->'completed')>10 OR jsonb_array_length(cfg->'missed')>10
  OR jsonb_array_length(cfg->'completed')+jsonb_array_length(cfg->'missed')=0 THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 missed_count=jsonb_array_length(cfg->'missed');
 IF missed_count>0 AND kind NOT IN ('partnerTask','partnerSeries','habit') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 IF kind='task' THEN
  SELECT creator_membership_id,creator_membership_id,title,id INTO owner_id,subject_id,item_title,resource FROM pactaris.tasks WHERE household_id=target AND id=item;
 ELSIF kind='partnerTask' THEN
  SELECT creator_id,assignee_id,fields->>'title',id,(fields->>'dueAt') IS NOT NULL INTO owner_id,subject_id,item_title,resource,has_missed_schedule FROM pactaris.partner_tasks WHERE household_id=target AND id=item;
 ELSIF kind='partnerSeries' THEN
  SELECT creator_id,assignee_id,fields->>'title',id INTO owner_id,subject_id,item_title,resource FROM pactaris.task_series WHERE household_id=target AND id=item;
 ELSIF kind='personalSeries' THEN
  SELECT creator_id,creator_id,fields->>'title',id INTO owner_id,subject_id,item_title,resource FROM pactaris.personal_task_series WHERE household_id=target AND id=item;
 ELSIF kind='habit' THEN
  SELECT a.holder_id,a.subject_id,a.title,a.id INTO owner_id,subject_id,item_title,resource FROM pactaris.authority_habits a WHERE a.household_id=target AND a.id=item;
 ELSE
  SELECT creator_membership_id,creator_membership_id,v.fields->>'title',r.id INTO owner_id,subject_id,item_title,resource FROM pactaris.routines r
   JOIN pactaris.routine_revisions v ON v.household_id=r.household_id AND v.routine_id=r.id AND v.revision=r.revision WHERE r.household_id=target AND r.id=item;
 END IF;
 IF owner_id IS NULL OR owner_id<>m.id OR NOT EXISTS(SELECT 1 FROM pactaris.memberships WHERE household_id=target AND id=subject_id AND status='active') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 IF missed_count>0 AND NOT has_missed_schedule THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF EXISTS(SELECT 1 FROM pactaris.automation_rules WHERE household_id=target AND attached_kind=kind AND attached_id=item) THEN
  IF EXISTS(SELECT 1 FROM pactaris.automation_rules a WHERE a.household_id=target AND a.attached_kind=kind AND a.attached_id=item AND a.owner_id<>m.id) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict';
  END IF;
  RETURN jsonb_build_object('attached',true,'existing',true);
 END IF;

 FOREACH branch IN ARRAY ARRAY['completed','missed'] LOOP
  IF branch='completed' THEN
   trig=CASE kind WHEN 'partnerTask' THEN 'taskDone' WHEN 'partnerSeries' THEN 'taskDone' WHEN 'habit' THEN 'habitReached'
    WHEN 'personalSeries' THEN 'ownTaskDone' WHEN 'task' THEN 'ownTaskDone' ELSE 'routineDone' END;
  ELSE
   trig=CASE kind WHEN 'partnerTask' THEN 'taskLate' WHEN 'partnerSeries' THEN 'taskLate' ELSE 'habitMissed' END;
  END IF;
  FOR action_row IN SELECT value FROM jsonb_array_elements(cfg->branch) LOOP
   IF coalesce(jsonb_typeof(action_row),'')<>'object' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
   IF (action_row-ARRAY['action','description','points','title','condition','catalogSelection'])<>'{}'::jsonb OR NOT action_row ?& ARRAY['action','description','points','title'] THEN
    RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
   IF action_row ? 'condition' AND NOT pactaris.item_condition_valid(action_row->'condition') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
   action_row=pactaris.automation_catalog_fields(target,m.id,action_row);
   action_kind=action_row->>'action';
   IF action_kind NOT IN ('pointsAdd','pointsTake','punishment','reward','notice') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
   IF action_kind='notice' THEN
    -- A notice is informational and needs the task right, not outcome authority.
    IF subject_id<>m.id AND kind IN ('partnerTask','partnerSeries','habit')
     AND NOT pactaris.authority_area(target,m.id,subject_id,'tasks') THEN
     RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
   ELSE
    -- Resource validation here is about the item type; one-off task ids are
    -- not series ids, so the exact item scope is stored separately below.
    PERFORM pactaris.automation_check(target,m,jsonb_build_object('name',left(coalesce(item_title,'Item outcome'),80),
     'subjectId',subject_id,'trigger',trig,'resourceId',NULL,'threshold',1,'windowDays',1,'action',action_kind,
     'points',action_row->'points','title',action_row->'title','description',coalesce(action_row->'description','""'::jsonb),'dailyLimit',20));
   END IF;
   INSERT INTO pactaris.automation_rules(household_id,id,owner_id,subject_id,name,trigger_kind,resource_id,threshold,window_days,action_kind,action_points,action_title,action_description,daily_limit,attached_kind,attached_id,item_condition,action_catalog_id,action_catalog_version)
   VALUES(target,gen_random_uuid(),m.id,subject_id,left(coalesce(item_title,'Item outcome'),80),trig,resource,1,1,action_kind,
    (action_row->>'points')::integer,action_row->>'title',coalesce(action_row->>'description',''),20,kind,item,coalesce(action_row->'condition','{"operator":"always","basis":"total","count":0,"limit":1}'::jsonb),(action_row->'catalogSelection'->>'itemId')::uuid,(action_row->'catalogSelection'->>'version')::bigint);
   action_count=action_count+1;
  END LOOP;
 END LOOP;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationAttach',item,jsonb_build_object('kind',kind,'actions',action_count));
 RETURN jsonb_build_object('attached',true,'actions',action_count);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_attach(uuid,uuid,uuid,jsonb) FROM PUBLIC;

ALTER FUNCTION pactaris.automation_save(uuid,uuid,uuid,jsonb) RENAME TO automation_save_before_catalog;
CREATE FUNCTION pactaris.automation_save(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;f jsonb;answer jsonb;rid uuid;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 f=pactaris.automation_catalog_fields(target,m.id,body->'fields');
 -- The guarded save routines write the catalogue columns with the action.
 answer=pactaris.automation_save_before_catalog(target,instance,actor,jsonb_set(body,'{fields}',f));
 RETURN answer;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_save(uuid,uuid,uuid,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.automation_save_before_catalog(uuid,uuid,uuid,jsonb) FROM PUBLIC;
CREATE OR REPLACE FUNCTION pactaris.automation_save_before_conditions(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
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
  INSERT INTO pactaris.automation_rules(household_id,id,owner_id,subject_id,name,trigger_kind,resource_id,threshold,window_days,action_kind,action_points,action_title,action_description,daily_limit,action_catalog_id,action_catalog_version)
   VALUES(target,rid,m.id,(f->>'subjectId')::uuid,f->>'name',f->>'trigger',(f->>'resourceId')::uuid,(f->>'threshold')::integer,(f->>'windowDays')::integer,
    f->>'action',(f->>'points')::integer,f->>'title',coalesce(f->>'description',''),(f->>'dailyLimit')::integer,(f->'catalogSelection'->>'itemId')::uuid,(f->'catalogSelection'->>'version')::bigint);
 ELSE
  SELECT * INTO r FROM pactaris.automation_rules WHERE household_id=target AND id=(body->>'ruleId')::uuid FOR UPDATE;
  IF NOT FOUND OR r.owner_id<>m.id OR r.attached_kind IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  IF r.version::text IS DISTINCT FROM body->>'version' OR r.state='archived' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
  rid=r.id;
  UPDATE pactaris.automation_rules SET subject_id=(f->>'subjectId')::uuid,name=f->>'name',trigger_kind=f->>'trigger',resource_id=(f->>'resourceId')::uuid,
   threshold=(f->>'threshold')::integer,window_days=(f->>'windowDays')::integer,action_kind=f->>'action',action_points=(f->>'points')::integer,
   action_title=f->>'title',action_description=coalesce(f->>'description',''),daily_limit=(f->>'dailyLimit')::integer,
   action_catalog_id=(f->'catalogSelection'->>'itemId')::uuid,action_catalog_version=(f->'catalogSelection'->>'version')::bigint,version=version+1,counting_since=statement_timestamp() WHERE household_id=target AND id=rid;
 END IF;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationSave',rid,jsonb_build_object('operationId',body->>'operationId'));
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','applied','ruleId',rid);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_save_before_conditions(uuid,uuid,uuid,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.automation_save_before_catalog(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;r pactaris.automation_rules;f jsonb:=body->'fields';c jsonb;
BEGIN
 c=coalesce(f->'condition','{"operator":"always","basis":"total","count":0,"limit":1}'::jsonb);
 IF NOT pactaris.item_condition_valid(c) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 m=pactaris.automation_member(target,instance,actor,body);
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 SELECT * INTO r FROM pactaris.automation_rules WHERE household_id=target AND id=(body->>'ruleId')::uuid FOR UPDATE;
 IF r.attached_kind IS NULL THEN
  IF c->>'operator'<>'always' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
  RETURN pactaris.automation_save_before_conditions(target,instance,actor,body);
 END IF;
 IF r.owner_id<>m.id THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 IF r.version::text IS DISTINCT FROM body->>'version' OR r.state='archived' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
 IF EXISTS(SELECT 1 FROM pactaris.households WHERE id=target AND status<>'active') OR m.safety_paused THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.paused'; END IF;
 -- Editing an attached action can never change the item, subject, branch or counting scope.
 IF (f->>'subjectId')::uuid IS DISTINCT FROM r.subject_id OR f->>'trigger' IS DISTINCT FROM r.trigger_kind
  OR (f->>'resourceId')::uuid IS DISTINCT FROM r.resource_id OR (f->>'threshold')::integer IS DISTINCT FROM r.threshold
  OR (f->>'windowDays')::integer IS DISTINCT FROM r.window_days THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF f->>'action'='notice' THEN
  IF r.owner_id<>r.subject_id AND NOT pactaris.authority_area(target,m.id,r.subject_id,'tasks') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 ELSE
  PERFORM pactaris.automation_check(target,m,jsonb_set(f,'{resourceId}','null'::jsonb));
 END IF;
 UPDATE pactaris.automation_rules SET name=f->>'name',action_kind=f->>'action',action_points=(f->>'points')::integer,
  action_title=f->>'title',action_description=f->>'description',daily_limit=(f->>'dailyLimit')::integer,item_condition=c,
  action_catalog_id=(f->'catalogSelection'->>'itemId')::uuid,action_catalog_version=(f->'catalogSelection'->>'version')::bigint,version=version+1,counting_since=statement_timestamp() WHERE household_id=target AND id=r.id;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationSave',r.id,jsonb_build_object('operationId',body->>'operationId'));
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','applied','ruleId',r.id);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_save_before_catalog(uuid,uuid,uuid,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.automation_save_before_conditions(uuid,uuid,uuid,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.automation_json(r pactaris.automation_rules,viewer uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT CASE WHEN r.action_kind='reward' AND r.owner_id=viewer THEN jsonb_set(j,'{fields,catalogSelection}',jsonb_build_object('itemId',r.action_catalog_id,'version',r.action_catalog_version::text)) ELSE j END
 FROM (SELECT jsonb_set(pactaris.automation_json_before_conditions(r,viewer),'{fields,condition}',r.item_condition) j) x
$$;
REVOKE ALL ON FUNCTION pactaris.automation_json(pactaris.automation_rules,uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION pactaris.automation_apply_before_conditions(r pactaris.automation_rules,e pactaris.automation_events) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE h pactaris.households;counted integer;detail jsonb:='{}';blocked text;op uuid;pair pactaris.authority_pairs;agreement pactaris.agreements;owner_account uuid;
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
 blocked=CASE r.action_kind WHEN 'pointsAdd' THEN 'reward' WHEN 'reward' THEN 'reward' WHEN 'notice' THEN NULL ELSE 'consequence' END;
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
 ELSIF r.action_kind='reward' THEN
  SELECT * INTO pair FROM pactaris.authority_pairs WHERE household_id=r.household_id AND holder_id=r.owner_id AND subject_id=r.subject_id;
  SELECT * INTO agreement FROM pactaris.agreements WHERE household_id=r.household_id AND id=pair.agreement_id;
  SELECT account_id INTO owner_account FROM pactaris.memberships WHERE household_id=r.household_id AND id=r.owner_id AND status='active';
  IF pair.agreement_id IS NULL OR NOT pactaris.activity_guard(r.household_id,h.instance_id,owner_account,r.owner_id,agreement.id,agreement.version,'reward',h.safety_version) THEN RETURN 'noRight'; END IF;
  IF NOT EXISTS(SELECT 1 FROM pactaris.catalog_items c WHERE c.household_id=r.household_id AND c.id=r.action_catalog_id AND c.creator_membership_id=r.owner_id AND c.state='draft' AND NOT EXISTS(SELECT 1 FROM pactaris.plan_freezable(r.household_id) frozen WHERE frozen.item=c.id AND frozen.frozen)) THEN RETURN 'blocked'; END IF;
  INSERT INTO pactaris.reward_redemptions(household_id,id,issuer_id,recipient_id,agreement_id,agreement_version,household_epoch,item_id,item_version,terms,points,state,expires_at)
   VALUES(r.household_id,op,r.owner_id,r.subject_id,agreement.id,agreement.version,h.safety_version,r.action_catalog_id,r.action_catalog_version,
    jsonb_build_object('kind','reward','title',r.action_title,'description',r.action_description,'source','automation','ruleId',r.id),0,'requested',now()+interval '14 days');
  INSERT INTO pactaris.catalog_receipts(operation_id,household_id,actor_membership_id,request_hash,result)
   VALUES(op,r.household_id,r.owner_id,encode(sha256(convert_to(r.id::text||':'||e.id::text||':'||op::text,'UTF8')),'hex'),jsonb_build_object('status','applied'));
  INSERT INTO pactaris.catalog_outbox VALUES(op,r.household_id,'catalog.redemptionOffer',now());
  PERFORM pactaris.notice(r.household_id,r.subject_id,NULL::uuid,'automation',r.id);
  detail=jsonb_build_object('rewardId',op);
 ELSE PERFORM pactaris.notice(r.household_id,r.owner_id,NULL::uuid,'automation',r.id);
 END IF;
 UPDATE pactaris.automation_rules SET counting_since=e.occurred_at+interval '1 microsecond' WHERE household_id=r.household_id AND id=r.id;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(r.household_id,gen_random_uuid(),NULL,'automation.applied',r.id,jsonb_build_object('action',r.action_kind,'eventId',e.id));
 RETURN 'applied'||detail::text;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_apply_before_conditions(pactaris.automation_rules,pactaris.automation_events) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.automation_apply(r pactaris.automation_rules,e pactaris.automation_events) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE units integer;used integer;result text;detail jsonb;points integer:=0;applied integer:=0;tasks jsonb:='[]';rewards jsonb:='[]';
BEGIN
 IF r.attached_kind IS NULL THEN RETURN pactaris.automation_apply_before_conditions(r,e); END IF;
 IF EXISTS(SELECT 1 FROM pactaris.plan_freezable(r.household_id) p WHERE p.item=r.attached_id AND p.frozen) THEN RETURN 'plan'; END IF;
 IF r.owner_id<>r.subject_id AND EXISTS(SELECT 1 FROM pactaris.authority_pairs p
  LEFT JOIN pactaris.relationships rel ON rel.household_id=p.household_id AND rel.id=p.relationship_id
  WHERE p.household_id=r.household_id AND p.holder_id=r.owner_id AND p.subject_id=r.subject_id
   AND (rel.status<>'active' OR EXISTS(SELECT 1 FROM pactaris.relationship_holds rh WHERE rh.household_id=p.household_id AND rh.relationship_id=p.relationship_id AND rh.paused))) THEN RETURN 'paused'; END IF;

 -- Do not apply a queued missed effect to a task since withdrawn or handed in.
 IF r.attached_kind IN ('partnerTask','partnerSeries') AND e.kind='taskLate' AND NOT EXISTS(
  SELECT 1 FROM pactaris.partner_tasks t WHERE t.household_id=e.household_id AND t.id=e.resource_id AND t.state NOT IN ('submitted','done','declined','cancelled')) THEN RETURN 'paused'; END IF;
 IF r.attached_kind='habit' AND NOT EXISTS(SELECT 1 FROM pactaris.authority_habits h WHERE h.household_id=r.household_id AND h.id=r.attached_id AND h.state='active') THEN RETURN 'paused'; END IF;
 units=pactaris.item_condition_units(r.item_condition,CASE WHEN e.kind IN ('habitReached','habitMissed') THEN e.item_total WHEN e.kind='taskLate' THEN 0 ELSE 1 END,
  CASE WHEN e.kind IN ('habitReached','habitMissed') THEN e.item_goal ELSE 1 END);
 IF units=0 THEN RETURN 'counted'; END IF;
 SELECT coalesce(sum(coalesce((u.detail->>'units')::integer,1)),0) INTO used FROM pactaris.automation_runs u
  WHERE u.household_id=r.household_id AND u.rule_id=r.id AND u.outcome='applied' AND u.at>now()-interval '1 day';
 IF used+units>r.daily_limit THEN RETURN 'dailyLimit'; END IF;
 -- All effects and the single run receipt share the worker transaction. Never partially commit a multiplier.
 BEGIN
 FOR n IN 1..units LOOP
  result=pactaris.automation_apply_before_conditions(r,e);
  IF result NOT LIKE 'applied%' THEN RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE=result; END IF;
  detail=substr(result,8)::jsonb;applied=applied+1;
  points=points+coalesce((detail->>'points')::integer,0);
  IF detail ? 'rewardId' THEN rewards=rewards||jsonb_build_array(detail->'rewardId'); END IF;
  IF detail ? 'taskId' THEN tasks=tasks||jsonb_build_array(detail->'taskId'); END IF;
 END LOOP;
 EXCEPTION WHEN SQLSTATE 'P9002' THEN RETURN SQLERRM;
 END;
 RETURN 'applied'||jsonb_build_object('units',applied,'points',CASE WHEN r.action_kind IN ('pointsAdd','pointsTake') THEN points ELSE NULL END,'taskIds',tasks,'rewardIds',rewards)::text;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_apply(pactaris.automation_rules,pactaris.automation_events) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.automation_apply_before_conditions(pactaris.automation_rules,pactaris.automation_events) FROM PUBLIC;

