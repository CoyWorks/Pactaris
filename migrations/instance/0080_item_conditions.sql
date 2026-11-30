-- Count conditions for item actions; earlier migration bytes stay unchanged.
ALTER TABLE pactaris.automation_rules ADD COLUMN item_condition jsonb NOT NULL DEFAULT '{"operator":"always","basis":"total","count":0,"limit":1}';
ALTER TABLE pactaris.automation_events ADD COLUMN item_total integer, ADD COLUMN item_goal integer;
CREATE FUNCTION pactaris.item_condition_valid(c jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_typeof(c)='object' AND c ?& ARRAY['operator','basis','count','limit']
  AND (c-ARRAY['operator','basis','count','limit'])='{}'::jsonb
  AND c->>'operator' IN ('always','<','>','!') AND c->>'basis' IN ('total','missing','extra')
  AND jsonb_typeof(c->'count')='number' AND (c->>'count')~'^(0|[1-9][0-9]{0,3})$'
  AND CASE WHEN (c->>'count')~'^(0|[1-9][0-9]{0,3})$' THEN (c->>'count')::integer BETWEEN 0 AND 1000 ELSE false END
  AND jsonb_typeof(c->'limit')='number' AND (c->>'limit')~'^[1-9][0-9]?$'
  AND CASE WHEN (c->>'limit')~'^[1-9][0-9]?$' THEN (c->>'limit')::integer BETWEEN 1 AND 20 ELSE false END,false)
$$;
REVOKE ALL ON FUNCTION pactaris.item_condition_valid(jsonb) FROM PUBLIC;
ALTER TABLE pactaris.automation_rules ADD CONSTRAINT automation_item_condition_valid CHECK(pactaris.item_condition_valid(item_condition));

CREATE FUNCTION pactaris.item_condition_units(c jsonb,total integer,goal integer) RETURNS integer
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE n integer;
BEGIN
 IF NOT pactaris.item_condition_valid(c) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF c->>'operator'='always' THEN RETURN 1; END IF;
 IF total IS NULL OR goal IS NULL THEN RETURN 0; END IF;
 n=CASE c->>'basis' WHEN 'missing' THEN greatest(0,goal-total) WHEN 'extra' THEN greatest(0,total-goal) ELSE total END;
 RETURN CASE c->>'operator' WHEN '<' THEN (n<(c->>'count')::integer)::integer WHEN '>' THEN (n>(c->>'count')::integer)::integer
  ELSE least((c->>'limit')::integer,greatest(0,n-(c->>'count')::integer)) END;
END $$;
REVOKE ALL ON FUNCTION pactaris.item_condition_units(jsonb,integer,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.automation_on_habit_result() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE subject uuid;goal integer;
BEGIN
 IF NEW.result IN ('reached','missed') THEN
  SELECT h.subject_id,h.goal INTO subject,goal FROM pactaris.authority_habits h WHERE h.household_id=NEW.household_id AND h.id=NEW.habit_id;
  PERFORM pactaris.automation_record(NEW.household_id,CASE NEW.result WHEN 'reached' THEN 'habitReached' ELSE 'habitMissed' END,subject,NEW.habit_id,NULL,
   'habit:'||NEW.habit_id::text||':'||NEW.period_start::text);
  UPDATE pactaris.automation_events SET item_total=NEW.total,item_goal=goal
   WHERE household_id=NEW.household_id AND dedupe='habit:'||NEW.habit_id::text||':'||NEW.period_start::text;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_on_habit_result() FROM PUBLIC;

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
   IF (action_row-ARRAY['action','description','points','title','condition'])<>'{}'::jsonb OR NOT action_row ?& ARRAY['action','description','points','title'] THEN
    RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
   IF action_row ? 'condition' AND NOT pactaris.item_condition_valid(action_row->'condition') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
   action_kind=action_row->>'action';
   IF action_kind NOT IN ('pointsAdd','pointsTake','punishment','notice') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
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
   INSERT INTO pactaris.automation_rules(household_id,id,owner_id,subject_id,name,trigger_kind,resource_id,threshold,window_days,action_kind,action_points,action_title,action_description,daily_limit,attached_kind,attached_id,item_condition)
   VALUES(target,gen_random_uuid(),m.id,subject_id,left(coalesce(item_title,'Item outcome'),80),trig,resource,1,1,action_kind,
    (action_row->>'points')::integer,action_row->>'title',coalesce(action_row->>'description',''),20,kind,item,coalesce(action_row->'condition','{"operator":"always","basis":"total","count":0,"limit":1}'::jsonb));
   action_count=action_count+1;
  END LOOP;
 END LOOP;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationAttach',item,jsonb_build_object('kind',kind,'actions',action_count));
 RETURN jsonb_build_object('attached',true,'actions',action_count);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_attach(uuid,uuid,uuid,jsonb) FROM PUBLIC;

ALTER FUNCTION pactaris.automation_json(pactaris.automation_rules,uuid) RENAME TO automation_json_before_conditions;
CREATE FUNCTION pactaris.automation_json(r pactaris.automation_rules,viewer uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT jsonb_set(pactaris.automation_json_before_conditions(r,viewer),'{fields,condition}',r.item_condition)
$$;
REVOKE ALL ON FUNCTION pactaris.automation_json(pactaris.automation_rules,uuid) FROM PUBLIC;

ALTER FUNCTION pactaris.automation_save(uuid,uuid,uuid,jsonb) RENAME TO automation_save_before_conditions;
CREATE FUNCTION pactaris.automation_save(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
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
  version=version+1,counting_since=statement_timestamp() WHERE household_id=target AND id=r.id;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationSave',r.id,jsonb_build_object('operationId',body->>'operationId'));
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','applied','ruleId',r.id);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_save(uuid,uuid,uuid,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.automation_save_before_conditions(uuid,uuid,uuid,jsonb) FROM PUBLIC;

ALTER FUNCTION pactaris.automation_apply(pactaris.automation_rules,pactaris.automation_events) RENAME TO automation_apply_before_conditions;
CREATE FUNCTION pactaris.automation_apply(r pactaris.automation_rules,e pactaris.automation_events) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE units integer;used integer;result text;detail jsonb;points integer:=0;applied integer:=0;tasks jsonb:='[]';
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
  IF detail ? 'taskId' THEN tasks=tasks||jsonb_build_array(detail->'taskId'); END IF;
 END LOOP;
 EXCEPTION WHEN SQLSTATE 'P9002' THEN RETURN SQLERRM;
 END;
 RETURN 'applied'||jsonb_build_object('units',applied,'points',CASE WHEN r.action_kind IN ('pointsAdd','pointsTake') THEN points ELSE NULL END,'taskIds',tasks)::text;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_apply(pactaris.automation_rules,pactaris.automation_events) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.automation_apply_before_conditions(pactaris.automation_rules,pactaris.automation_events) FROM PUBLIC;

-- Fence pending attached outcomes on both sides of a safety transition, so
-- pausing and resuming before the worker runs never replays the old backlog.
CREATE FUNCTION pactaris.automation_item_safety_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 UPDATE pactaris.automation_rules SET counting_since=statement_timestamp()
  WHERE household_id=NEW.household_id AND attached_kind IS NOT NULL
   AND (owner_id=NEW.id OR subject_id=NEW.id);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_item_safety_fence() FROM PUBLIC;
CREATE TRIGGER automation_item_member_fence AFTER UPDATE OF safety_paused,status ON pactaris.memberships FOR EACH ROW
 WHEN (OLD.safety_paused IS DISTINCT FROM NEW.safety_paused OR OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION pactaris.automation_item_safety_fence();
CREATE FUNCTION pactaris.automation_item_household_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 UPDATE pactaris.automation_rules SET counting_since=statement_timestamp() WHERE household_id=NEW.id AND attached_kind IS NOT NULL;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_item_household_fence() FROM PUBLIC;
CREATE TRIGGER automation_item_household_fence AFTER UPDATE OF status,safety_version ON pactaris.households FOR EACH ROW
 WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.safety_version IS DISTINCT FROM NEW.safety_version) EXECUTE FUNCTION pactaris.automation_item_household_fence();
CREATE FUNCTION pactaris.automation_item_hold_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 UPDATE pactaris.automation_rules r SET counting_since=statement_timestamp()
 WHERE r.household_id=NEW.household_id AND r.attached_kind IS NOT NULL AND EXISTS(
  SELECT 1 FROM pactaris.authority_pairs p WHERE p.household_id=r.household_id AND p.relationship_id=NEW.relationship_id
   AND p.holder_id=r.owner_id AND p.subject_id=r.subject_id);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_item_hold_fence() FROM PUBLIC;
CREATE TRIGGER automation_item_hold_fence AFTER INSERT OR UPDATE OF paused ON pactaris.relationship_holds
 FOR EACH ROW EXECUTE FUNCTION pactaris.automation_item_hold_fence();
CREATE FUNCTION pactaris.automation_item_habit_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 UPDATE pactaris.automation_rules SET counting_since=statement_timestamp()
 WHERE household_id=NEW.household_id AND attached_kind='habit' AND attached_id=NEW.id;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_item_habit_fence() FROM PUBLIC;
CREATE TRIGGER automation_item_habit_fence AFTER UPDATE OF state ON pactaris.authority_habits FOR EACH ROW
 WHEN (OLD.state IS DISTINCT FROM NEW.state) EXECUTE FUNCTION pactaris.automation_item_habit_fence();
