-- Versioned outbound webhook snapshots and delivery queue. No destination secrets in the database.
CREATE TABLE pactaris.webhook_destinations(
 household_id uuid NOT NULL,id uuid NOT NULL,owner_id uuid NOT NULL,name text NOT NULL,origin text NOT NULL,fingerprint text NOT NULL,enabled boolean NOT NULL DEFAULT true,
 PRIMARY KEY(household_id,id),FOREIGN KEY(household_id,owner_id) REFERENCES pactaris.memberships(household_id,id));
CREATE TABLE pactaris.webhook_consents(
 household_id uuid NOT NULL,destination_id uuid NOT NULL,subject_id uuid NOT NULL,fingerprint text NOT NULL,allowed_since timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(household_id,destination_id,subject_id),FOREIGN KEY(household_id,destination_id) REFERENCES pactaris.webhook_destinations(household_id,id),
 FOREIGN KEY(household_id,subject_id) REFERENCES pactaris.memberships(household_id,id));
ALTER TABLE pactaris.automation_rules ADD COLUMN webhook_id uuid,ADD COLUMN webhook_reference text NOT NULL DEFAULT '' CHECK(char_length(webhook_reference)<=120),
 DROP CONSTRAINT automation_rules_action_kind_check,DROP CONSTRAINT automation_rules_check,
 ADD CONSTRAINT automation_rules_action_kind_check CHECK(action_kind IN ('pointsAdd','pointsTake','punishment','reward','notice','webhook')),
 ADD CONSTRAINT automation_rules_check CHECK(owner_id<>subject_id OR action_kind IN ('notice','webhook')),
 ADD CONSTRAINT automation_rules_webhook_fk FOREIGN KEY(household_id,webhook_id) REFERENCES pactaris.webhook_destinations(household_id,id),
 ADD CONSTRAINT automation_rules_webhook_pair CHECK((action_kind='webhook')=(webhook_id IS NOT NULL));
ALTER TABLE pactaris.automation_events ADD COLUMN webhook_context jsonb;
CREATE TABLE pactaris.webhook_deliveries(
 household_id uuid NOT NULL,id uuid NOT NULL,destination_id uuid NOT NULL,rule_id uuid NOT NULL,rule_version bigint NOT NULL,owner_id uuid NOT NULL,subject_id uuid NOT NULL,
 fingerprint text NOT NULL,payload jsonb,event_at timestamptz NOT NULL,state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','delivered','failed','cancelled')),
 attempts integer NOT NULL DEFAULT 0,http_status integer,next_attempt timestamptz NOT NULL DEFAULT now(),lease uuid,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(household_id,id),FOREIGN KEY(household_id,destination_id) REFERENCES pactaris.webhook_destinations(household_id,id));
CREATE INDEX webhook_deliveries_pending ON pactaris.webhook_deliveries(next_attempt) WHERE state IN ('pending','sending');
DO $$DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['webhook_destinations','webhook_consents','webhook_deliveries'] LOOP
  EXECUTE format('ALTER TABLE pactaris.%I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE pactaris.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY command_only ON pactaris.%I FOR ALL USING(pactaris.command_executor()) WITH CHECK(pactaris.command_executor())',t);
 END LOOP;
END $$;

CREATE FUNCTION pactaris.webhook_sync(instance uuid,configured jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE e jsonb;d pactaris.webhook_destinations;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.webhook.config',0));
 FOR e IN SELECT value FROM jsonb_array_elements(configured) LOOP
  IF NOT EXISTS(SELECT 1 FROM pactaris.households h JOIN pactaris.memberships m ON m.household_id=h.id
   WHERE h.id=(e->>'householdId')::uuid AND h.instance_id=instance AND m.id=(e->>'ownerId')::uuid AND m.status='active') THEN CONTINUE; END IF;
  SELECT * INTO d FROM pactaris.webhook_destinations WHERE household_id=(e->>'householdId')::uuid AND id=(e->>'id')::uuid;
  IF d.id IS NOT NULL AND (d.fingerprint IS DISTINCT FROM e->>'fingerprint' OR d.owner_id IS DISTINCT FROM (e->>'ownerId')::uuid OR NOT d.enabled) THEN
   DELETE FROM pactaris.webhook_consents WHERE household_id=d.household_id AND destination_id=d.id;
   UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=d.household_id AND destination_id=d.id AND state IN ('pending','sending');
  END IF;
  INSERT INTO pactaris.webhook_destinations(household_id,id,owner_id,name,origin,fingerprint) VALUES((e->>'householdId')::uuid,(e->>'id')::uuid,(e->>'ownerId')::uuid,e->>'name',e->>'origin',e->>'fingerprint')
   ON CONFLICT(household_id,id) DO UPDATE SET owner_id=excluded.owner_id,name=excluded.name,origin=excluded.origin,fingerprint=excluded.fingerprint,enabled=true;
 END LOOP;
 FOR d IN SELECT x.* FROM pactaris.webhook_destinations x JOIN pactaris.households h ON h.id=x.household_id WHERE h.instance_id=instance AND x.enabled
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(configured) cfg WHERE cfg->>'id'=x.id::text AND cfg->>'householdId'=x.household_id::text) LOOP
  UPDATE pactaris.webhook_destinations SET enabled=false WHERE household_id=d.household_id AND id=d.id;
  DELETE FROM pactaris.webhook_consents WHERE household_id=d.household_id AND destination_id=d.id;
  UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=d.household_id AND destination_id=d.id AND state IN ('pending','sending');
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_sync(uuid,jsonb) FROM PUBLIC;

CREATE FUNCTION pactaris.webhook_command(target uuid,instance uuid,actor uuid,body jsonb,change_consent boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;d pactaris.webhook_destinations;dest jsonb;history jsonb;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 IF change_consent THEN
  SELECT * INTO d FROM pactaris.webhook_destinations WHERE household_id=target AND id=(body->>'destinationId')::uuid AND enabled;
  IF d.id IS NULL OR (d.owner_id<>m.id AND NOT pactaris.authority_area(target,d.owner_id,m.id,'outcomes')) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  IF body->'allowed'='true'::jsonb THEN
   INSERT INTO pactaris.webhook_consents(household_id,destination_id,subject_id,fingerprint) VALUES(target,d.id,m.id,d.fingerprint) ON CONFLICT(household_id,destination_id,subject_id) DO UPDATE SET fingerprint=excluded.fingerprint,allowed_since=statement_timestamp();
  ELSE
   DELETE FROM pactaris.webhook_consents WHERE household_id=target AND destination_id=d.id AND subject_id=m.id;
   UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=target AND destination_id=d.id AND m.id IN (owner_id,subject_id) AND state IN ('pending','sending');
  END IF;
  INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters) VALUES(target,gen_random_uuid(),actor,'workspace.webhookConsent',d.id,jsonb_build_object('allowed',body->'allowed'));
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'origin',x.origin,'ownerId',x.owner_id,'mine',x.owner_id=m.id,'consented',EXISTS(SELECT 1 FROM pactaris.webhook_consents c WHERE c.household_id=target AND c.destination_id=x.id AND c.subject_id=m.id AND c.fingerprint=x.fingerprint)) ORDER BY x.name),'[]') INTO dest
 FROM pactaris.webhook_destinations x WHERE x.household_id=target AND x.enabled AND (x.owner_id=m.id OR pactaris.authority_area(target,x.owner_id,m.id,'outcomes'));
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'destinationId',x.destination_id,'ruleId',x.rule_id,'state',x.state,'attempts',x.attempts,'httpStatus',x.http_status,'createdAt',x.created_at) ORDER BY x.created_at DESC),'[]') INTO history
 FROM (SELECT * FROM pactaris.webhook_deliveries WHERE household_id=target AND m.id IN (owner_id,subject_id) ORDER BY created_at DESC LIMIT 50) x;
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status',CASE WHEN change_consent THEN 'applied' ELSE 'listed' END,'webhooks',jsonb_build_object('destinations',dest,'deliveries',history));
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_command(uuid,uuid,uuid,jsonb,boolean) FROM PUBLIC;

-- Snapshot the actual source at event creation, before it can be edited. Private
-- notes, check-in answers, proof identifiers/URLs and account credentials never enter this record.
CREATE FUNCTION pactaris.webhook_capture() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE p pactaris.partner_tasks;t pactaris.tasks;a pactaris.authority_habits;r pactaris.authority_habit_results;creator_member uuid;detail jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pactaris.automation_rules rule WHERE rule.household_id=NEW.household_id AND rule.subject_id=NEW.subject_id AND rule.trigger_kind=NEW.kind AND (rule.resource_id IS NULL OR rule.resource_id IN (NEW.resource_id,NEW.parent_id)) AND pactaris.webhook_allowed(rule)) THEN RETURN NEW; END IF;
 IF NEW.kind IN ('taskDone','taskLate') THEN
  SELECT * INTO p FROM pactaris.partner_tasks WHERE household_id=NEW.household_id AND id=NEW.resource_id;
  creator_member=p.creator_id;
  detail=jsonb_build_object('kind','assignedTask','id',p.id,'version',p.version::text,'title',p.fields->>'title','description',p.fields->>'description','state',p.state,'priority',p.fields->>'priority','dueAt',p.fields->'dueAt','availableAt',p.available_at,'seriesId',p.series_id,'occurrenceDate',p.occurrence_date,
   'schedule',(SELECT schedule FROM pactaris.task_series WHERE household_id=p.household_id AND id=p.series_id),
   'proofRequired',coalesce(p.fields->'proofRequired','false'),'configuredReward',jsonb_build_object('points',p.fields->'rewardPoints','catalogue',p.fields->'sharedReward'));
 ELSIF NEW.kind='ownTaskDone' THEN
  SELECT * INTO t FROM pactaris.tasks WHERE household_id=NEW.household_id AND id=NEW.resource_id;creator_member=t.creator_membership_id;
  detail=jsonb_build_object('kind','personalTask','id',t.id,'version',t.version::text,'title',t.title,'description',t.description,'priority',t.priority,'state',t.state,'createdAt',t.created_at,'updatedAt',t.updated_at,'dueAt',t.due_at,'seriesId',t.personal_series_id,
   'schedule',(SELECT schedule FROM pactaris.personal_task_series WHERE household_id=t.household_id AND id=t.personal_series_id));
 ELSIF NEW.kind IN ('habitReached','habitMissed') THEN
  SELECT * INTO a FROM pactaris.authority_habits WHERE household_id=NEW.household_id AND id=NEW.resource_id;creator_member=a.holder_id;
  SELECT * INTO r FROM pactaris.authority_habit_results WHERE household_id=a.household_id AND habit_id=a.id AND period_start=split_part(NEW.dedupe,':',3)::date;
  detail=jsonb_build_object('kind','assignedHabit','id',a.id,'version',a.version::text,'title',a.title,'description',a.description,'state',a.state,'category',a.category,'timeZone',a.time_zone,'period',a.period,'mode',a.mode,'goal',a.goal,'weekdays',a.weekdays,
   'progress',jsonb_build_object('periodStart',r.period_start,'total',r.total,'result',r.result),'configuredReward',jsonb_build_object('points',a.reward_points,'extraPoints',a.extra_points,'extraLimit',a.extra_limit),'configuredConsequence',jsonb_build_object('points',a.penalty_points,'title',a.punishment));
 END IF;
 IF detail IS NOT NULL AND EXISTS(SELECT 1 FROM pactaris.automation_rules rule WHERE rule.household_id=NEW.household_id AND rule.owner_id=creator_member AND rule.subject_id=NEW.subject_id AND rule.trigger_kind=NEW.kind AND pactaris.webhook_allowed(rule)) THEN NEW.webhook_context=jsonb_build_object('resource',detail,'creator',jsonb_build_object('membershipId',creator_member,'displayName',(SELECT display_name FROM pactaris.memberships WHERE household_id=NEW.household_id AND id=creator_member)),
  'subject',jsonb_build_object('membershipId',NEW.subject_id,'displayName',(SELECT display_name FROM pactaris.memberships WHERE household_id=NEW.household_id AND id=NEW.subject_id))); END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_capture() FROM PUBLIC;
CREATE TRIGGER webhook_capture BEFORE INSERT ON pactaris.automation_events FOR EACH ROW EXECUTE FUNCTION pactaris.webhook_capture();

CREATE FUNCTION pactaris.webhook_rule_valid(target uuid,rule_owner uuid,f jsonb) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 IF f->>'action'='webhook' THEN
  IF f->>'trigger' NOT IN ('taskDone','taskLate','ownTaskDone','habitReached','habitMissed') OR NOT EXISTS(SELECT 1 FROM pactaris.webhook_destinations d WHERE d.household_id=target AND d.id=(f->>'webhookId')::uuid AND d.owner_id=rule_owner AND d.enabled) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 ELSE IF f ? 'webhookId' OR f ? 'webhookReference' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 END IF;
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_rule_valid(uuid,uuid,jsonb) FROM PUBLIC;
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
   IF (action_row-ARRAY['action','description','points','title','condition','catalogSelection','webhookId','webhookReference'])<>'{}'::jsonb OR NOT action_row ?& ARRAY['action','description','points','title'] THEN
    RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
   IF action_row ? 'condition' AND NOT pactaris.item_condition_valid(action_row->'condition') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
   action_row=pactaris.automation_catalog_fields(target,m.id,action_row);
   action_kind=action_row->>'action';
   PERFORM pactaris.webhook_rule_valid(target,m.id,action_row||jsonb_build_object('trigger',trig));
   IF action_kind NOT IN ('pointsAdd','pointsTake','punishment','reward','notice','webhook') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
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
   INSERT INTO pactaris.automation_rules(household_id,id,owner_id,subject_id,name,trigger_kind,resource_id,threshold,window_days,action_kind,action_points,action_title,action_description,daily_limit,attached_kind,attached_id,item_condition,action_catalog_id,action_catalog_version,webhook_id,webhook_reference)
   VALUES(target,gen_random_uuid(),m.id,subject_id,left(coalesce(item_title,'Item outcome'),80),trig,resource,1,1,action_kind,
    (action_row->>'points')::integer,action_row->>'title',coalesce(action_row->>'description',''),20,kind,item,coalesce(action_row->'condition','{"operator":"always","basis":"total","count":0,"limit":1}'::jsonb),(action_row->'catalogSelection'->>'itemId')::uuid,(action_row->'catalogSelection'->>'version')::bigint,(action_row->>'webhookId')::uuid,coalesce(action_row->>'webhookReference',''));
   action_count=action_count+1;
  END LOOP;
 END LOOP;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationAttach',item,jsonb_build_object('kind',kind,'actions',action_count));
 RETURN jsonb_build_object('attached',true,'actions',action_count);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_attach(uuid,uuid,uuid,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.automation_check(target uuid,m pactaris.memberships,f jsonb) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE subject uuid;resource uuid;personal boolean;trig text;ok boolean;
BEGIN
 subject=(f->>'subjectId')::uuid;resource=(f->>'resourceId')::uuid;trig=f->>'trigger';personal=subject=m.id;
 IF NOT EXISTS(SELECT 1 FROM pactaris.memberships WHERE household_id=target AND id=subject AND status='active') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF NOT personal AND NOT pactaris.authority_area(target,m.id,subject,'outcomes') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 -- Owner decision: nobody gives themselves points, rewards or punishments; personal actions cannot grant outcomes.
 IF personal AND f->>'action' NOT IN ('notice','webhook') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 -- What a Dom may watch: the sub's tasks, habits and breaches. Own tasks and routines are private.
 IF NOT personal AND trig IN ('ownTaskDone','routineDone') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 ok=resource IS NULL OR CASE
   WHEN trig IN ('taskDone','taskLate') THEN EXISTS(SELECT 1 FROM pactaris.task_series WHERE household_id=target AND id=resource AND assignee_id=subject AND (personal OR creator_id=m.id))
   WHEN trig IN ('habitReached','habitMissed') THEN EXISTS(SELECT 1 FROM pactaris.authority_habits WHERE household_id=target AND id=resource AND subject_id=subject AND (personal OR holder_id=m.id))
   WHEN trig='ownTaskDone' THEN EXISTS(SELECT 1 FROM pactaris.personal_task_series WHERE household_id=target AND id=resource AND creator_id=m.id)
   WHEN trig='routineDone' THEN EXISTS(SELECT 1 FROM pactaris.routines WHERE household_id=target AND id=resource AND creator_membership_id=m.id)
   ELSE false END;
 IF NOT ok THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_check(uuid,pactaris.memberships,jsonb) FROM PUBLIC;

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
  INSERT INTO pactaris.automation_rules(household_id,id,owner_id,subject_id,name,trigger_kind,resource_id,threshold,window_days,action_kind,action_points,action_title,action_description,daily_limit,action_catalog_id,action_catalog_version,webhook_id,webhook_reference)
   VALUES(target,rid,m.id,(f->>'subjectId')::uuid,f->>'name',f->>'trigger',(f->>'resourceId')::uuid,(f->>'threshold')::integer,(f->>'windowDays')::integer,
    f->>'action',(f->>'points')::integer,f->>'title',coalesce(f->>'description',''),(f->>'dailyLimit')::integer,(f->'catalogSelection'->>'itemId')::uuid,(f->'catalogSelection'->>'version')::bigint,(f->>'webhookId')::uuid,coalesce(f->>'webhookReference',''));
 ELSE
  SELECT * INTO r FROM pactaris.automation_rules WHERE household_id=target AND id=(body->>'ruleId')::uuid FOR UPDATE;
  IF NOT FOUND OR r.owner_id<>m.id OR r.attached_kind IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  IF r.version::text IS DISTINCT FROM body->>'version' OR r.state='archived' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
  rid=r.id;
  UPDATE pactaris.automation_rules SET subject_id=(f->>'subjectId')::uuid,name=f->>'name',trigger_kind=f->>'trigger',resource_id=(f->>'resourceId')::uuid,
   threshold=(f->>'threshold')::integer,window_days=(f->>'windowDays')::integer,action_kind=f->>'action',action_points=(f->>'points')::integer,
   action_title=f->>'title',action_description=coalesce(f->>'description',''),daily_limit=(f->>'dailyLimit')::integer,
   action_catalog_id=(f->'catalogSelection'->>'itemId')::uuid,action_catalog_version=(f->'catalogSelection'->>'version')::bigint,webhook_id=(f->>'webhookId')::uuid,webhook_reference=coalesce(f->>'webhookReference',''),version=version+1,counting_since=statement_timestamp() WHERE household_id=target AND id=rid;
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
  action_catalog_id=(f->'catalogSelection'->>'itemId')::uuid,action_catalog_version=(f->'catalogSelection'->>'version')::bigint,webhook_id=(f->>'webhookId')::uuid,webhook_reference=coalesce(f->>'webhookReference',''),version=version+1,counting_since=statement_timestamp() WHERE household_id=target AND id=r.id;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationSave',r.id,jsonb_build_object('operationId',body->>'operationId'));
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','applied','ruleId',r.id);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_save_before_catalog(uuid,uuid,uuid,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.automation_save_before_conditions(uuid,uuid,uuid,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.automation_save(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;f jsonb;answer jsonb;rid uuid;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 PERFORM pactaris.webhook_rule_valid(target,m.id,body->'fields');
 f=pactaris.automation_catalog_fields(target,m.id,body->'fields');
 -- The guarded save routines write the catalogue columns with the action.
 answer=pactaris.automation_save_before_catalog(target,instance,actor,jsonb_set(body,'{fields}',f));
 RETURN answer;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_save(uuid,uuid,uuid,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.automation_save_before_catalog(uuid,uuid,uuid,jsonb) FROM PUBLIC;
CREATE OR REPLACE FUNCTION pactaris.automation_json(r pactaris.automation_rules,viewer uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT CASE WHEN r.action_kind='webhook' THEN jsonb_set(jsonb_set(j,'{fields,webhookId}',to_jsonb(r.webhook_id)),'{fields,webhookReference}',to_jsonb(r.webhook_reference))
 WHEN r.action_kind='reward' AND r.owner_id=viewer THEN jsonb_set(j,'{fields,catalogSelection}',jsonb_build_object('itemId',r.action_catalog_id,'version',r.action_catalog_version::text)) ELSE j END
 FROM (SELECT jsonb_set(pactaris.automation_json_before_conditions(r,viewer),'{fields,condition}',r.item_condition) j) x
$$;
REVOKE ALL ON FUNCTION pactaris.automation_json(pactaris.automation_rules,uuid) FROM PUBLIC;

CREATE FUNCTION pactaris.webhook_allowed(r pactaris.automation_rules) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT r.state='active' AND r.action_kind='webhook' AND pactaris.automation_within_plan(r.household_id,r.id)
  AND EXISTS(SELECT 1 FROM pactaris.households WHERE id=r.household_id AND status='active')
  AND NOT EXISTS(SELECT 1 FROM pactaris.memberships WHERE household_id=r.household_id AND id IN (r.owner_id,r.subject_id) AND (status<>'active' OR safety_paused))
  AND (r.owner_id=r.subject_id OR (pactaris.authority_area(r.household_id,r.owner_id,r.subject_id,'outcomes') AND EXISTS(SELECT 1 FROM pactaris.authority_pairs p JOIN pactaris.relationships rel ON rel.household_id=p.household_id AND rel.id=p.relationship_id WHERE p.household_id=r.household_id AND p.holder_id=r.owner_id AND p.subject_id=r.subject_id AND rel.status='active')))
  AND EXISTS(SELECT 1 FROM pactaris.webhook_destinations d JOIN pactaris.webhook_consents c ON c.household_id=d.household_id AND c.destination_id=d.id AND c.fingerprint=d.fingerprint AND c.subject_id=r.subject_id WHERE d.household_id=r.household_id AND d.id=r.webhook_id AND d.enabled AND d.owner_id=r.owner_id AND EXISTS(SELECT 1 FROM pactaris.webhook_consents own WHERE own.household_id=d.household_id AND own.destination_id=d.id AND own.subject_id=r.owner_id AND own.fingerprint=d.fingerprint))
  AND NOT EXISTS(SELECT 1 FROM pactaris.personal_limits WHERE household_id=r.household_id AND membership_id IN (r.owner_id,r.subject_id) AND coalesce(limits->'blockedActivities','[]'::jsonb)?'task')
  AND NOT EXISTS(SELECT 1 FROM pactaris.plan_freezable(r.household_id) p WHERE p.item=r.attached_id AND p.frozen)
  AND NOT EXISTS(SELECT 1 FROM pactaris.authority_pairs p JOIN pactaris.relationship_holds h ON h.household_id=p.household_id AND h.relationship_id=p.relationship_id WHERE p.household_id=r.household_id AND p.holder_id=r.owner_id AND p.subject_id=r.subject_id AND h.paused)
$$;
REVOKE ALL ON FUNCTION pactaris.webhook_allowed(pactaris.automation_rules) FROM PUBLIC;
CREATE OR REPLACE FUNCTION pactaris.automation_apply_before_conditions(r pactaris.automation_rules,e pactaris.automation_events) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE h pactaris.households;counted integer;detail jsonb:='{}';blocked text;op uuid;pair pactaris.authority_pairs;agreement pactaris.agreements;owner_account uuid;endpoint pactaris.webhook_destinations;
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
 blocked=CASE r.action_kind WHEN 'pointsAdd' THEN 'reward' WHEN 'reward' THEN 'reward' WHEN 'notice' THEN NULL WHEN 'webhook' THEN 'task' ELSE 'consequence' END;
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
 ELSIF r.action_kind='webhook' THEN
  IF NOT pactaris.webhook_allowed(r) OR EXISTS(SELECT 1 FROM pactaris.webhook_consents c WHERE c.household_id=r.household_id AND c.destination_id=r.webhook_id AND c.subject_id IN (r.owner_id,r.subject_id) AND c.allowed_since>e.occurred_at) OR e.webhook_context IS NULL OR e.webhook_context->'creator'->>'membershipId' IS DISTINCT FROM r.owner_id::text THEN RETURN 'blocked'; END IF;
  SELECT * INTO endpoint FROM pactaris.webhook_destinations WHERE household_id=r.household_id AND id=r.webhook_id;
  INSERT INTO pactaris.webhook_deliveries(household_id,id,destination_id,rule_id,rule_version,owner_id,subject_id,fingerprint,event_at,payload)
   VALUES(r.household_id,op,r.webhook_id,r.id,r.version,r.owner_id,r.subject_id,endpoint.fingerprint,e.occurred_at,
    jsonb_build_object('schemaVersion',1,'id',op,'type',e.kind,'occurredAt',e.occurred_at,'dynamic',jsonb_build_object('id',r.household_id),
     'automation',jsonb_build_object('id',r.id,'name',r.name,'version',r.version::text,'reference',r.webhook_reference,'condition',r.item_condition,'message',r.action_description),
     'source',e.webhook_context));
  detail=jsonb_build_object('deliveryId',op);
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

CREATE FUNCTION pactaris.webhook_claim(instance uuid,token uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE d pactaris.webhook_deliveries;r pactaris.automation_rules;
BEGIN
 UPDATE pactaris.automation_events e SET webhook_context=NULL WHERE e.webhook_context IS NOT NULL AND e.occurred_at<now()-interval '7 days' AND EXISTS(SELECT 1 FROM pactaris.households h WHERE h.id=e.household_id AND h.instance_id=instance);
 UPDATE pactaris.webhook_deliveries SET payload=NULL WHERE payload IS NOT NULL AND state IN ('delivered','failed','cancelled') AND created_at<now()-interval '7 days' AND EXISTS(SELECT 1 FROM pactaris.households h WHERE h.id=household_id AND h.instance_id=instance);
 DELETE FROM pactaris.webhook_deliveries old_delivery WHERE old_delivery.created_at<now()-interval '30 days' AND EXISTS(SELECT 1 FROM pactaris.households h WHERE h.id=old_delivery.household_id AND h.instance_id=instance);
 FOR d IN SELECT x.* FROM pactaris.webhook_deliveries x JOIN pactaris.households h ON h.id=x.household_id WHERE h.instance_id=instance
  AND x.state IN ('pending','sending') AND x.next_attempt<=now() ORDER BY x.next_attempt LIMIT 20 FOR UPDATE OF x SKIP LOCKED LOOP
  SELECT * INTO r FROM pactaris.automation_rules WHERE household_id=d.household_id AND id=d.rule_id;
  IF r.id IS NULL OR r.version<>d.rule_version OR NOT pactaris.webhook_allowed(r)
   OR NOT EXISTS(SELECT 1 FROM pactaris.webhook_destinations WHERE household_id=d.household_id AND id=d.destination_id AND fingerprint=d.fingerprint AND enabled)
   OR (d.payload->'source'->'resource'->>'kind'='assignedTask' AND NOT EXISTS(SELECT 1 FROM pactaris.partner_tasks t WHERE t.household_id=d.household_id AND t.id=(d.payload->'source'->'resource'->>'id')::uuid AND t.state NOT IN ('cancelled','declined')))
   OR (d.payload->'source'->'resource'->>'kind'='personalTask' AND NOT EXISTS(SELECT 1 FROM pactaris.tasks t WHERE t.household_id=d.household_id AND t.id=(d.payload->'source'->'resource'->>'id')::uuid AND t.state<>'archived'))
   OR (d.payload->'source'->'resource'->>'kind'='assignedHabit' AND NOT EXISTS(SELECT 1 FROM pactaris.authority_habits a WHERE a.household_id=d.household_id AND a.id=(d.payload->'source'->'resource'->>'id')::uuid AND a.state='active' AND NOT a.plan_frozen))
   OR d.created_at<now()-interval '1 day' OR d.attempts>=5 THEN
   UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=d.household_id AND id=d.id;CONTINUE;
  END IF;
  UPDATE pactaris.webhook_deliveries SET state='sending',attempts=attempts+1,lease=token,next_attempt=now()+interval '2 minutes' WHERE household_id=d.household_id AND id=d.id;
  RETURN jsonb_build_object('id',d.id,'destinationId',d.destination_id,'fingerprint',d.fingerprint,'payload',d.payload);
 END LOOP;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_claim(uuid,uuid) FROM PUBLIC;
CREATE FUNCTION pactaris.webhook_finish(instance uuid,delivery uuid,token uuid,http integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 UPDATE pactaris.webhook_deliveries d SET http_status=http,state=CASE WHEN http BETWEEN 200 AND 299 THEN 'delivered' WHEN d.attempts>=5 OR (http BETWEEN 300 AND 499 AND http NOT IN (408,429)) THEN 'failed' ELSE 'pending' END,
  next_attempt=now()+make_interval(secs=>least(3600,30*power(4,d.attempts-1)::integer))
 WHERE d.id=delivery AND d.lease=token AND d.state='sending' AND EXISTS(SELECT 1 FROM pactaris.households h WHERE h.id=d.household_id AND h.instance_id=instance);
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_finish(uuid,uuid,uuid,integer) FROM PUBLIC;
CREATE FUNCTION pactaris.webhook_member_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 UPDATE pactaris.webhook_deliveries SET state=CASE WHEN state IN ('pending','sending') THEN 'cancelled' ELSE state END,payload=NULL WHERE household_id=NEW.household_id AND NEW.id IN (owner_id,subject_id);
 DELETE FROM pactaris.webhook_consents WHERE household_id=NEW.household_id AND subject_id=NEW.id;
 UPDATE pactaris.automation_events SET webhook_context=NULL WHERE household_id=NEW.household_id AND (subject_id=NEW.id OR webhook_context->'creator'->>'membershipId'=NEW.id::text);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_member_fence() FROM PUBLIC;
CREATE TRIGGER webhook_member_fence AFTER UPDATE OF status,safety_paused ON pactaris.memberships FOR EACH ROW
 WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.safety_paused IS DISTINCT FROM NEW.safety_paused) EXECUTE FUNCTION pactaris.webhook_member_fence();

CREATE FUNCTION pactaris.webhook_household_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=NEW.id AND state IN ('pending','sending');
 UPDATE pactaris.automation_events SET webhook_context=NULL WHERE household_id=NEW.id;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_household_fence() FROM PUBLIC;
CREATE TRIGGER webhook_household_fence AFTER UPDATE OF status,safety_version ON pactaris.households FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.safety_version IS DISTINCT FROM NEW.safety_version) EXECUTE FUNCTION pactaris.webhook_household_fence();
CREATE FUNCTION pactaris.webhook_hold_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 UPDATE pactaris.webhook_deliveries d SET state='cancelled',payload=NULL WHERE d.household_id=NEW.household_id AND d.state IN ('pending','sending') AND EXISTS(SELECT 1 FROM pactaris.authority_pairs p WHERE p.household_id=d.household_id AND p.relationship_id=NEW.relationship_id AND p.holder_id=d.owner_id AND p.subject_id=d.subject_id);
 UPDATE pactaris.automation_events e SET webhook_context=NULL WHERE e.household_id=NEW.household_id AND EXISTS(SELECT 1 FROM pactaris.authority_pairs p WHERE p.household_id=e.household_id AND p.relationship_id=NEW.relationship_id AND p.holder_id::text=e.webhook_context->'creator'->>'membershipId' AND p.subject_id=e.subject_id);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_hold_fence() FROM PUBLIC;
CREATE TRIGGER webhook_hold_fence AFTER INSERT OR UPDATE OF paused ON pactaris.relationship_holds FOR EACH ROW EXECUTE FUNCTION pactaris.webhook_hold_fence();

CREATE FUNCTION pactaris.webhook_source_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 UPDATE pactaris.webhook_deliveries d SET state='cancelled',payload=NULL WHERE d.household_id=NEW.household_id AND d.state IN ('pending','sending') AND d.payload->'source'->'resource'->>'id'=NEW.id::text;
 UPDATE pactaris.automation_events e SET webhook_context=NULL WHERE e.household_id=NEW.household_id AND e.resource_id=NEW.id;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_source_fence() FROM PUBLIC;
CREATE TRIGGER webhook_habit_fence AFTER UPDATE OF state ON pactaris.authority_habits FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state) EXECUTE FUNCTION pactaris.webhook_source_fence();
CREATE TRIGGER webhook_task_archive_fence AFTER UPDATE OF state ON pactaris.tasks FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state AND NEW.state='archived') EXECUTE FUNCTION pactaris.webhook_source_fence();
CREATE TRIGGER webhook_partner_cancel_fence AFTER UPDATE OF state ON pactaris.partner_tasks FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state AND NEW.state IN ('cancelled','declined')) EXECUTE FUNCTION pactaris.webhook_source_fence();
