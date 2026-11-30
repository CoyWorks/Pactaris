-- Item forms may define several completion and missed outcomes. Each action is
-- stored as a normal attached rule so the existing worker, audit and safety
-- checks continue to apply independently to every effect.
DROP INDEX pactaris.automation_rules_one_attachment;
CREATE INDEX automation_rules_attachment ON pactaris.automation_rules(household_id,attached_kind,attached_id)
 WHERE attached_kind IS NOT NULL;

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
  SELECT holder_id,subject_id,title,id INTO owner_id,subject_id,item_title,resource FROM pactaris.authority_habits WHERE household_id=target AND id=item;
 ELSE
  SELECT creator_membership_id,creator_membership_id,v.fields->>'title',r.id INTO owner_id,subject_id,item_title,resource FROM pactaris.routines r
   JOIN pactaris.routine_revisions v ON v.household_id=r.household_id AND v.routine_id=r.id AND v.revision=r.revision WHERE r.household_id=target AND r.id=item;
 END IF;
 IF owner_id IS NULL OR owner_id<>m.id OR NOT EXISTS(SELECT 1 FROM pactaris.memberships WHERE household_id=target AND id=subject_id AND status='active') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 IF missed_count>0 AND NOT has_missed_schedule THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF EXISTS(SELECT 1 FROM pactaris.automation_rules WHERE household_id=target AND attached_kind=kind AND attached_id=item) THEN
  IF EXISTS(SELECT 1 FROM pactaris.automation_rules WHERE household_id=target AND attached_kind=kind AND attached_id=item AND owner_id<>m.id) THEN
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
   IF (action_row-ARRAY['action','description','points','title'])<>'{}'::jsonb OR jsonb_object_length(action_row)<>4 THEN
    RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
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
   INSERT INTO pactaris.automation_rules(household_id,id,owner_id,subject_id,name,trigger_kind,resource_id,threshold,window_days,action_kind,action_points,action_title,action_description,daily_limit,attached_kind,attached_id)
   VALUES(target,gen_random_uuid(),m.id,subject_id,left(coalesce(item_title,'Item outcome'),80),trig,resource,1,1,action_kind,
    (action_row->>'points')::integer,action_row->>'title',coalesce(action_row->>'description',''),20,kind,item);
   action_count=action_count+1;
  END LOOP;
 END LOOP;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationAttach',item,jsonb_build_object('kind',kind,'actions',action_count));
 RETURN jsonb_build_object('attached',true,'actions',action_count);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_attach(uuid,uuid,uuid,jsonb) FROM PUBLIC;
