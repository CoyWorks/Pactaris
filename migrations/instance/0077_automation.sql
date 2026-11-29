-- Automation rules (#39; owner decisions, 28 November 2026; docs/AUTOMATION.md).
-- "When this happens [N times within D days], then do that." Bounded and checked again every time it runs:
-- * A Dom with the points-and-punishments right over a sub writes rules about that sub. Anyone writes rules
--   about themselves, but a personal rule only sends a notice: nobody gives themselves points or rewards.
-- * The sub sees every rule about them and what it did. Nothing is hidden.
-- * Every run re-checks the dynamic's state, both people's pause, the Dom's current right, points being on and
--   the sub's blocked activities. A rule never accepts anything, clears a pause or acts after a link ends.
-- * Actions do not create events, so one rule never sets off another. Each rule runs at most N times a day.
-- * Above the plan's limit only the oldest active rules of a person run; nothing is deleted.

-- What happened. Written in the same transaction as the change (or by the worker for a missed due time), kept
-- for 31 days so rules can count over a window and the preview can look back.
CREATE TABLE pactaris.automation_events (
 household_id uuid NOT NULL REFERENCES pactaris.households(id),id bigint GENERATED ALWAYS AS IDENTITY,
 kind text NOT NULL CHECK(kind IN ('taskDone','taskLate','habitReached','habitMissed','breach','ownTaskDone','routineDone')),
 subject_id uuid NOT NULL,resource_id uuid,parent_id uuid,dedupe text NOT NULL CHECK(char_length(dedupe)<=200),
 occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),processed boolean NOT NULL DEFAULT false,
 PRIMARY KEY(household_id,id),UNIQUE(household_id,dedupe)
);
CREATE INDEX automation_events_pending ON pactaris.automation_events(id) WHERE NOT processed;
CREATE INDEX automation_events_subject ON pactaris.automation_events(household_id,subject_id,kind,occurred_at);

CREATE TABLE pactaris.automation_rules (
 household_id uuid NOT NULL,id uuid NOT NULL,owner_id uuid NOT NULL,subject_id uuid NOT NULL,
 version bigint NOT NULL DEFAULT 1,state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','paused','archived')),
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 80),
 trigger_kind text NOT NULL CHECK(trigger_kind IN ('taskDone','taskLate','habitReached','habitMissed','breach','ownTaskDone','routineDone')),
 resource_id uuid,threshold integer NOT NULL DEFAULT 1 CHECK(threshold BETWEEN 1 AND 50),window_days integer NOT NULL DEFAULT 1 CHECK(window_days BETWEEN 1 AND 30),
 action_kind text NOT NULL CHECK(action_kind IN ('pointsAdd','pointsTake','punishment','notice')),
 action_points integer CHECK(action_points BETWEEN 1 AND 10000),action_title text CHECK(char_length(action_title) BETWEEN 1 AND 120),
 action_description text NOT NULL DEFAULT '' CHECK(char_length(action_description)<=500),
 daily_limit integer NOT NULL DEFAULT 3 CHECK(daily_limit BETWEEN 1 AND 20),
 counting_since timestamptz NOT NULL DEFAULT statement_timestamp(),created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(household_id,id),
 FOREIGN KEY(household_id,owner_id) REFERENCES pactaris.memberships(household_id,id),
 FOREIGN KEY(household_id,subject_id) REFERENCES pactaris.memberships(household_id,id),
 -- A personal rule only notifies; points and punishments need someone else holding the right.
 CHECK(owner_id<>subject_id OR action_kind='notice'),
 CHECK((action_kind IN ('pointsAdd','pointsTake'))=(action_points IS NOT NULL)),
 CHECK((action_kind='punishment')=(action_title IS NOT NULL))
);
CREATE INDEX automation_rules_trigger ON pactaris.automation_rules(household_id,subject_id,trigger_kind) WHERE state='active';
CREATE INDEX automation_rules_owner ON pactaris.automation_rules(household_id,owner_id);

-- One row per rule and event: idempotency and the history both people see.
CREATE TABLE pactaris.automation_runs (
 household_id uuid NOT NULL,rule_id uuid NOT NULL,event_id bigint NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('applied','counted','paused','noRight','pointsOff','blocked','dailyLimit','plan')),
 detail jsonb NOT NULL DEFAULT '{}',at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(household_id,rule_id,event_id),
 FOREIGN KEY(household_id,rule_id) REFERENCES pactaris.automation_rules(household_id,id)
);
CREATE INDEX automation_runs_recent ON pactaris.automation_runs(household_id,rule_id,at DESC);

DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['automation_events','automation_rules','automation_runs'] LOOP
  EXECUTE format('ALTER TABLE pactaris.%I ENABLE ROW LEVEL SECURITY',name);
  EXECUTE format('ALTER TABLE pactaris.%I FORCE ROW LEVEL SECURITY',name);
  EXECUTE format('CREATE POLICY command_only ON pactaris.%I FOR ALL USING(pactaris.command_executor()) WITH CHECK(pactaris.command_executor())',name);
 END LOOP;
END $$;

-- Recording events --------------------------------------------------------------------------------------------

CREATE FUNCTION pactaris.automation_record(target uuid,event_kind text,subject uuid,resource uuid,parent uuid,dedupe_key text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 INSERT INTO pactaris.automation_events(household_id,kind,subject_id,resource_id,parent_id,dedupe)
 VALUES(target,event_kind,subject,resource,parent,dedupe_key) ON CONFLICT(household_id,dedupe) DO NOTHING
$$;
REVOKE ALL ON FUNCTION pactaris.automation_record(uuid,text,uuid,uuid,uuid,text) FROM PUBLIC;

CREATE FUNCTION pactaris.automation_on_partner_task() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 IF NEW.state='done' AND OLD.state IS DISTINCT FROM 'done' THEN
  PERFORM pactaris.automation_record(NEW.household_id,'taskDone',NEW.assignee_id,NEW.id,NEW.series_id,'taskDone:'||NEW.id::text);
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_on_partner_task() FROM PUBLIC;
CREATE TRIGGER automation_partner_task AFTER UPDATE OF state ON pactaris.partner_tasks FOR EACH ROW EXECUTE FUNCTION pactaris.automation_on_partner_task();

CREATE FUNCTION pactaris.automation_on_task() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 IF NEW.state='done' AND OLD.state IS DISTINCT FROM 'done' THEN
  PERFORM pactaris.automation_record(NEW.household_id,'ownTaskDone',NEW.creator_membership_id,NEW.id,NEW.personal_series_id,'ownTaskDone:'||NEW.id::text||':'||NEW.version::text);
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_on_task() FROM PUBLIC;
CREATE TRIGGER automation_task AFTER UPDATE OF state ON pactaris.tasks FOR EACH ROW EXECUTE FUNCTION pactaris.automation_on_task();

CREATE FUNCTION pactaris.automation_on_habit_result() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE subject uuid;
BEGIN
 IF NEW.result IN ('reached','missed') THEN
  SELECT subject_id INTO subject FROM pactaris.authority_habits WHERE household_id=NEW.household_id AND id=NEW.habit_id;
  PERFORM pactaris.automation_record(NEW.household_id,CASE NEW.result WHEN 'reached' THEN 'habitReached' ELSE 'habitMissed' END,subject,NEW.habit_id,NULL,
   'habit:'||NEW.habit_id::text||':'||NEW.period_start::text);
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_on_habit_result() FROM PUBLIC;
CREATE TRIGGER automation_habit_result AFTER INSERT ON pactaris.authority_habit_results FOR EACH ROW EXECUTE FUNCTION pactaris.automation_on_habit_result();

CREATE FUNCTION pactaris.automation_on_exchange() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 IF NEW.kind='breach' THEN PERFORM pactaris.automation_record(NEW.household_id,'breach',NEW.recipient_id,NEW.id,NULL,'breach:'||NEW.id::text); END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_on_exchange() FROM PUBLIC;
CREATE TRIGGER automation_exchange AFTER INSERT ON pactaris.exchanges FOR EACH ROW EXECUTE FUNCTION pactaris.automation_on_exchange();

CREATE FUNCTION pactaris.automation_on_progress() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE creator uuid;
BEGIN
 SELECT creator_membership_id INTO creator FROM pactaris.routines WHERE household_id=NEW.household_id AND id=NEW.routine_id;
 PERFORM pactaris.automation_record(NEW.household_id,'routineDone',creator,NEW.routine_id,NULL,'routine:'||NEW.id::text);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_on_progress() FROM PUBLIC;
CREATE TRIGGER automation_progress AFTER INSERT ON pactaris.progress_events FOR EACH ROW EXECUTE FUNCTION pactaris.automation_on_progress();

-- Plans ---------------------------------------------------------------------------------------------------------

-- The plan limit with the new key (`automation.rules.max`: Free 2, level 1 10, level 2 50; docs/HOUSEHOLD_PLANS.md).
CREATE OR REPLACE FUNCTION pactaris.plan_limit(target uuid,key text) RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE raw text;
BEGIN
 SELECT capabilities->>key INTO raw FROM pactaris.household_entitlements WHERE household_id=target;
 IF raw~'^[0-9]{1,5}$' THEN RETURN raw::integer; END IF;
 RETURN CASE key WHEN 'members.active.max' THEN 4 WHEN 'oneoff.open.max' THEN 10 WHEN 'series.active.max' THEN 3
  WHEN 'habits.assigned.max' THEN 3 WHEN 'routines.active.max' THEN 3 WHEN 'plan.horizon.days' THEN 14
  WHEN 'catalog.rewards.max' THEN 5 WHEN 'catalog.punishments.max' THEN 5 WHEN 'shop.items.max' THEN 5
  WHEN 'automation.rules.max' THEN 2 WHEN 'history.days' THEN 30 ELSE 0 END;
END $$;
REVOKE ALL ON FUNCTION pactaris.plan_limit(uuid,text) FROM PUBLIC;

-- Whether a rule is within its writer's plan: only the oldest active rules up to the limit run.
CREATE FUNCTION pactaris.automation_within_plan(target uuid,rule uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT coalesce((SELECT x.n<=pactaris.plan_limit(target,'automation.rules.max') FROM (
   SELECT id,row_number() OVER (ORDER BY created_at,id) AS n FROM pactaris.automation_rules
   WHERE household_id=target AND state='active' AND owner_id=(SELECT owner_id FROM pactaris.automation_rules WHERE household_id=target AND id=rule)) x
  WHERE x.id=rule),false)
$$;
REVOKE ALL ON FUNCTION pactaris.automation_within_plan(uuid,uuid) FROM PUBLIC;

-- Notices -------------------------------------------------------------------------------------------------------

ALTER TABLE pactaris.member_notices DROP CONSTRAINT member_notices_kind_check;
ALTER TABLE pactaris.member_notices
 ADD CONSTRAINT member_notices_kind_check CHECK(kind IN ('permission','proposal','journal','breach','answered','invited','accepted','ended','delegated','points','habit','purchase','transfer','approval','session','automation'));

-- An automation notice reaches the rule's writer while the rule exists and they still hold the right (or it is theirs).
CREATE OR REPLACE FUNCTION pactaris.notice_visible(target uuid,recipient uuid,notice_kind text,resource uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT CASE
  WHEN notice_kind IN ('permission','proposal','journal','breach','answered') THEN EXISTS(
   SELECT 1 FROM pactaris.exchanges x WHERE x.household_id=target AND x.id=resource AND x.state<>'withdrawn'
    AND recipient IN (x.author_id,x.recipient_id) AND pactaris.exchange_allowed(target,x.kind,x.author_id,x.recipient_id))
  WHEN notice_kind IN ('invited','accepted','ended') THEN EXISTS(
   SELECT 1 FROM pactaris.authority_links l WHERE l.household_id=target AND l.id=resource AND recipient IN (l.dom_id,l.sub_id))
  WHEN notice_kind='delegated' THEN EXISTS(
   SELECT 1 FROM pactaris.authority_delegations d JOIN pactaris.authority_links l ON l.household_id=d.household_id AND l.id=d.link_id
    WHERE d.household_id=target AND d.id=resource AND d.delegate_id=recipient AND d.state='active' AND l.state='active'
     AND (d.ends_at IS NULL OR d.ends_at>now()))
  WHEN notice_kind='points' THEN EXISTS(SELECT 1 FROM pactaris.point_adjustments p WHERE p.household_id=target AND p.id=resource AND p.recipient_id=recipient)
  WHEN notice_kind='habit' THEN EXISTS(SELECT 1 FROM pactaris.authority_habits h WHERE h.household_id=target AND h.id=resource AND h.subject_id=recipient AND h.state<>'archived' AND pactaris.authority_area(target,h.holder_id,h.subject_id,'outcomes'))
  WHEN notice_kind='purchase' THEN EXISTS(SELECT 1 FROM pactaris.reward_redemptions r WHERE r.household_id=target AND r.id=resource AND r.issuer_id=recipient AND pactaris.authority_area(target,r.issuer_id,r.recipient_id,'outcomes'))
  WHEN notice_kind='transfer' THEN EXISTS(SELECT 1 FROM pactaris.authority_transfers t WHERE t.household_id=target AND t.id=resource AND recipient IN (t.sub_id,t.from_dom,t.to_dom,t.proposer_id))
  WHEN notice_kind='approval' THEN EXISTS(SELECT 1 FROM pactaris.partner_tasks t JOIN pactaris.task_approvals a ON a.household_id=t.household_id AND a.task_id=t.id AND a.round=t.approval_round
    WHERE t.household_id=target AND t.id=resource AND t.state='submitted' AND a.approver_id=recipient AND a.decision IS NULL AND (t.creator_id=recipient OR pactaris.authority_area(target,recipient,t.assignee_id,'approve')))
  WHEN notice_kind='session' THEN coalesce(pactaris.play_session_access(target,resource,recipient),'none') IN ('owner','view','edit')
  WHEN notice_kind='automation' THEN EXISTS(SELECT 1 FROM pactaris.automation_rules r WHERE r.household_id=target AND r.id=resource AND r.owner_id=recipient AND r.state<>'archived'
    AND (r.owner_id=r.subject_id OR pactaris.authority_area(target,r.owner_id,r.subject_id,'outcomes')))
  ELSE false END
$$;
REVOKE ALL ON FUNCTION pactaris.notice_visible(uuid,uuid,text,uuid) FROM PUBLIC;

-- The worker ----------------------------------------------------------------------------------------------------

-- Whether an event matches a rule's trigger. A rule names no item (any), the item, or the series an item came from.
CREATE FUNCTION pactaris.automation_matches(r pactaris.automation_rules,e pactaris.automation_events) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT e.kind=r.trigger_kind AND e.subject_id=r.subject_id AND (r.resource_id IS NULL OR r.resource_id IN (e.resource_id,e.parent_id))
$$;

-- Due times that passed without the task being done or handed in: one 'taskLate' event per task and due time.
CREATE FUNCTION pactaris.automation_scan_late(instance uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE n integer;
BEGIN
 WITH late AS (
  INSERT INTO pactaris.automation_events(household_id,kind,subject_id,resource_id,parent_id,dedupe,occurred_at)
  SELECT t.household_id,'taskLate',t.assignee_id,t.id,t.series_id,'taskLate:'||t.id::text||':'||(t.fields->>'dueAt'),(t.fields->>'dueAt')::timestamptz
  FROM pactaris.partner_tasks t JOIN pactaris.households h ON h.id=t.household_id
  WHERE h.instance_id=instance AND h.status='active' AND t.state NOT IN ('submitted','done','declined','cancelled')
   AND (t.fields->>'dueAt')::timestamptz<now() AND (t.fields->>'dueAt')::timestamptz>now()-interval '2 days'
   AND EXISTS(SELECT 1 FROM pactaris.automation_rules r WHERE r.household_id=t.household_id AND r.subject_id=t.assignee_id AND r.trigger_kind='taskLate' AND r.state='active')
  ON CONFLICT(household_id,dedupe) DO NOTHING RETURNING 1)
 SELECT count(*) INTO n FROM late;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_scan_late(uuid) FROM PUBLIC;

-- Apply one rule to one event. Returns the outcome; the caller holds the dynamic's lock.
CREATE FUNCTION pactaris.automation_apply(r pactaris.automation_rules,e pactaris.automation_events) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE h pactaris.households;counted integer;detail jsonb:='{}';blocked text;op uuid;
BEGIN
 -- Counting: events since the rule started counting (or last fired), within the window, up to this one.
 SELECT count(*) INTO counted FROM pactaris.automation_events x
  WHERE x.household_id=e.household_id AND x.kind=r.trigger_kind AND x.subject_id=r.subject_id
   AND (r.resource_id IS NULL OR r.resource_id IN (x.resource_id,x.parent_id))
   AND x.occurred_at>=r.counting_since AND x.occurred_at>e.occurred_at-make_interval(days=>r.window_days) AND x.id<=e.id;
 IF counted<r.threshold THEN RETURN 'counted'; END IF;
 SELECT * INTO h FROM pactaris.households WHERE id=r.household_id;
 IF NOT pactaris.automation_within_plan(r.household_id,r.id) THEN RETURN 'plan'; END IF;
 IF (SELECT count(*) FROM pactaris.automation_runs WHERE household_id=r.household_id AND rule_id=r.id AND outcome='applied' AND at>now()-interval '1 day')>=r.daily_limit THEN
  RETURN 'dailyLimit'; END IF;
 IF h.status<>'active' OR EXISTS(SELECT 1 FROM pactaris.memberships m WHERE m.household_id=r.household_id AND m.id IN (r.owner_id,r.subject_id) AND (m.status<>'active' OR m.safety_paused)) THEN
  RETURN 'paused'; END IF;
 IF r.owner_id<>r.subject_id AND NOT pactaris.authority_area(r.household_id,r.owner_id,r.subject_id,'outcomes') THEN RETURN 'noRight'; END IF;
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
 ELSE
  PERFORM pactaris.notice(r.household_id,r.owner_id,NULL::uuid,'automation',r.id);
 END IF;
 UPDATE pactaris.automation_rules SET counting_since=e.occurred_at+interval '1 microsecond' WHERE household_id=r.household_id AND id=r.id;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(r.household_id,gen_random_uuid(),NULL,'automation.applied',r.id,jsonb_build_object('action',r.action_kind,'eventId',e.id));
 RETURN 'applied'||detail::text;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_apply(pactaris.automation_rules,pactaris.automation_events) FROM PUBLIC;

-- Process pending events, bounded. Returns whether anything was processed. Old events are pruned.
CREATE FUNCTION pactaris.run_automation(instance uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE e pactaris.automation_events;r pactaris.automation_rules;result text;any_done boolean:=false;
BEGIN
 PERFORM pactaris.automation_scan_late(instance);
 FOR e IN SELECT x.* FROM pactaris.automation_events x JOIN pactaris.households h ON h.id=x.household_id
  WHERE h.instance_id=instance AND NOT x.processed ORDER BY x.id LIMIT 64 LOOP
  IF NOT pg_try_advisory_xact_lock(hashtextextended('pactaris.household.'||e.household_id::text,0)) THEN CONTINUE; END IF;
  any_done=true;
  FOR r IN SELECT * FROM pactaris.automation_rules WHERE household_id=e.household_id AND subject_id=e.subject_id AND trigger_kind=e.kind AND state='active'
   AND (resource_id IS NULL OR resource_id IN (e.resource_id,e.parent_id)) AND counting_since<=e.occurred_at ORDER BY created_at,id LOOP
   IF EXISTS(SELECT 1 FROM pactaris.automation_runs WHERE household_id=r.household_id AND rule_id=r.id AND event_id=e.id) THEN CONTINUE; END IF;
   result=pactaris.automation_apply(r,e);
   INSERT INTO pactaris.automation_runs(household_id,rule_id,event_id,outcome,detail)
    VALUES(r.household_id,r.id,e.id,CASE WHEN result LIKE 'applied%' THEN 'applied' ELSE result END,
     CASE WHEN result LIKE 'applied%' THEN substr(result,8)::jsonb ELSE '{}'::jsonb END);
  END LOOP;
  UPDATE pactaris.automation_events SET processed=true WHERE household_id=e.household_id AND id=e.id;
 END LOOP;
 DELETE FROM pactaris.automation_runs WHERE outcome='counted' AND at<now()-interval '31 days';
 DELETE FROM pactaris.automation_events x USING pactaris.households h
  WHERE h.id=x.household_id AND h.instance_id=instance AND x.processed AND x.occurred_at<now()-interval '31 days'
   AND NOT EXISTS(SELECT 1 FROM pactaris.automation_runs u WHERE u.household_id=x.household_id AND u.event_id=x.id);
 RETURN any_done;
END $$;
REVOKE ALL ON FUNCTION pactaris.run_automation(uuid) FROM PUBLIC;

-- Commands (workspace actions) ----------------------------------------------------------------------------------

CREATE FUNCTION pactaris.automation_member(target uuid,instance uuid,actor uuid,body jsonb) RETURNS pactaris.memberships
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pactaris.households WHERE id=target AND instance_id=instance AND status<>'closed') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 SELECT * INTO m FROM pactaris.memberships WHERE household_id=target AND id=(body->>'membershipId')::uuid AND account_id=actor AND status='active';
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 RETURN m;
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_member(uuid,uuid,uuid,jsonb) FROM PUBLIC;

-- The item a rule watches: a Dom series or task, a habit, an own series or task, or a routine.
CREATE FUNCTION pactaris.automation_resource_title(target uuid,trigger text,resource uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT CASE WHEN resource IS NULL THEN NULL
  WHEN trigger IN ('taskDone','taskLate') THEN coalesce((SELECT fields->>'title' FROM pactaris.task_series WHERE household_id=target AND id=resource),
   (SELECT fields->>'title' FROM pactaris.partner_tasks WHERE household_id=target AND id=resource))
  WHEN trigger IN ('habitReached','habitMissed') THEN (SELECT title FROM pactaris.authority_habits WHERE household_id=target AND id=resource)
  WHEN trigger='ownTaskDone' THEN coalesce((SELECT fields->>'title' FROM pactaris.personal_task_series WHERE household_id=target AND id=resource ORDER BY version DESC LIMIT 1),
   (SELECT title FROM pactaris.tasks WHERE household_id=target AND id=resource))
  WHEN trigger='routineDone' THEN (SELECT v.fields->>'title' FROM pactaris.routines r JOIN pactaris.routine_revisions v ON v.household_id=r.household_id AND v.routine_id=r.id AND v.revision=r.revision
   WHERE r.household_id=target AND r.id=resource)
  END
$$;
REVOKE ALL ON FUNCTION pactaris.automation_resource_title(uuid,text,uuid) FROM PUBLIC;

-- One rule as the app shows it, with its last runs (not the silent 'counted' ones).
CREATE FUNCTION pactaris.automation_json(r pactaris.automation_rules,viewer uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT jsonb_build_object('ruleId',r.id,'version',r.version::text,'state',r.state,'mine',r.owner_id=viewer,
  'ownerId',r.owner_id,'ownerName',(SELECT display_name FROM pactaris.memberships WHERE household_id=r.household_id AND id=r.owner_id),
  'subjectId',r.subject_id,'subjectName',(SELECT display_name FROM pactaris.memberships WHERE household_id=r.household_id AND id=r.subject_id),
  'planPaused',r.state='active' AND NOT pactaris.automation_within_plan(r.household_id,r.id),
  'fields',jsonb_build_object('name',r.name,'subjectId',r.subject_id,'trigger',r.trigger_kind,'resourceId',r.resource_id,'threshold',r.threshold,'windowDays',r.window_days,
   'action',r.action_kind,'points',r.action_points,'title',r.action_title,'description',r.action_description,'dailyLimit',r.daily_limit),
  'resourceTitle',pactaris.automation_resource_title(r.household_id,r.trigger_kind,r.resource_id),
  'runs',(SELECT coalesce(jsonb_agg(jsonb_build_object('outcome',u.outcome,'at',to_char(u.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     'points',(u.detail->>'points')::integer) ORDER BY u.at DESC),'[]'::jsonb)
   FROM (SELECT * FROM pactaris.automation_runs WHERE household_id=r.household_id AND rule_id=r.id AND outcome<>'counted' ORDER BY at DESC LIMIT 5) u))
$$;

REVOKE ALL ON FUNCTION pactaris.automation_json(pactaris.automation_rules,uuid) FROM PUBLIC;

-- The rules the viewer wrote, the rules about them, the people they may write rules about, and the items
-- each rule can watch. Archived rules are listed only with archived=true.
CREATE FUNCTION pactaris.automation_list(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;rules jsonb;people jsonb;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);
 SELECT coalesce(jsonb_agg(pactaris.automation_json(r,m.id) ORDER BY r.owner_id<>m.id,r.created_at,r.id),'[]'::jsonb) INTO rules
  FROM pactaris.automation_rules r WHERE r.household_id=target AND m.id IN (r.owner_id,r.subject_id)
   AND (r.state='archived')=coalesce((body->>'archived')::boolean,false)
  LIMIT 100;
 -- Yourself, then everyone you hold the points-and-punishments right over, each with the items a rule may watch.
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',o.id,'name',o.display_name,'self',o.id=m.id,'items',(
   SELECT coalesce(jsonb_agg(jsonb_build_object('kind',i.kind,'id',i.id,'title',i.title) ORDER BY i.kind,i.title,i.id),'[]'::jsonb) FROM (
    SELECT 'habit' AS kind,a.id,a.title FROM pactaris.authority_habits a WHERE a.household_id=target AND a.subject_id=o.id AND a.state<>'archived' AND (o.id=m.id OR a.holder_id=m.id)
    UNION ALL SELECT 'series',s.id,s.fields->>'title' FROM pactaris.task_series s WHERE s.household_id=target AND s.assignee_id=o.id AND s.state IN ('active','blocked') AND (o.id=m.id OR s.creator_id=m.id)
    UNION ALL SELECT 'ownSeries',s.id,s.fields->>'title' FROM pactaris.personal_task_series s WHERE o.id=m.id AND s.household_id=target AND s.creator_id=m.id AND s.state IN ('active','blocked')
    UNION ALL SELECT 'routine',r.id,v.fields->>'title' FROM pactaris.routines r JOIN pactaris.routine_revisions v ON v.household_id=r.household_id AND v.routine_id=r.id AND v.revision=r.revision
     WHERE o.id=m.id AND r.household_id=target AND r.creator_membership_id=m.id AND r.state IN ('active','paused')
    LIMIT 60) i))
   ORDER BY o.id<>m.id,o.display_name,o.id),'[]'::jsonb) INTO people
  FROM pactaris.memberships o WHERE o.household_id=target AND o.status='active'
   AND (o.id=m.id OR pactaris.authority_area(target,m.id,o.id,'outcomes'));
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','listed',
  'automation',jsonb_build_object('rules',rules,'people',people,'limit',pactaris.plan_limit(target,'automation.rules.max'),
   'pointsEnabled',(SELECT points_enabled FROM pactaris.households WHERE id=target)));
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_list(uuid,uuid,uuid,jsonb) FROM PUBLIC;

-- Validate a rule's fields for this writer; raises workspace.invalid or workspace.denied.
CREATE FUNCTION pactaris.automation_check(target uuid,m pactaris.memberships,f jsonb) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE subject uuid;resource uuid;personal boolean;trig text;ok boolean;
BEGIN
 subject=(f->>'subjectId')::uuid;resource=(f->>'resourceId')::uuid;trig=f->>'trigger';personal=subject=m.id;
 IF NOT EXISTS(SELECT 1 FROM pactaris.memberships WHERE household_id=target AND id=subject AND status='active') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF NOT personal AND NOT pactaris.authority_area(target,m.id,subject,'outcomes') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 -- Owner decision: nobody gives themselves points, rewards or punishments; a personal rule only notifies.
 IF personal AND f->>'action'<>'notice' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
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

-- Create (ruleId null: the operation ID becomes the rule ID) or update a rule. Updating restarts its counting.
CREATE FUNCTION pactaris.automation_save(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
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
  IF (SELECT count(*) FROM pactaris.automation_rules WHERE household_id=target AND owner_id=m.id AND state='active')>=pactaris.plan_limit(target,'automation.rules.max') THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='plan.limit'; END IF;
  INSERT INTO pactaris.automation_rules(household_id,id,owner_id,subject_id,name,trigger_kind,resource_id,threshold,window_days,action_kind,action_points,action_title,action_description,daily_limit)
   VALUES(target,rid,m.id,(f->>'subjectId')::uuid,f->>'name',f->>'trigger',(f->>'resourceId')::uuid,(f->>'threshold')::integer,(f->>'windowDays')::integer,
    f->>'action',(f->>'points')::integer,f->>'title',coalesce(f->>'description',''),(f->>'dailyLimit')::integer);
 ELSE
  SELECT * INTO r FROM pactaris.automation_rules WHERE household_id=target AND id=(body->>'ruleId')::uuid FOR UPDATE;
  IF NOT FOUND OR r.owner_id<>m.id THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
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

-- Pause, resume, archive or restore (to paused). The writer, always; pausing and archiving are never refused.
CREATE FUNCTION pactaris.automation_state(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;r pactaris.automation_rules;next text;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);next=body->>'state';
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 SELECT * INTO r FROM pactaris.automation_rules WHERE household_id=target AND id=(body->>'ruleId')::uuid FOR UPDATE;
 IF NOT FOUND OR r.owner_id<>m.id THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 IF r.version::text IS DISTINCT FROM body->>'version' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
 IF next NOT IN ('active','paused','archived') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF next='active' THEN
  IF r.state='archived' THEN next='paused'; END IF;
  IF next='active' AND r.state<>'active' AND (SELECT count(*) FROM pactaris.automation_rules WHERE household_id=target AND owner_id=m.id AND state='active')>=pactaris.plan_limit(target,'automation.rules.max') THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='plan.limit'; END IF;
  IF next='active' AND r.owner_id<>r.subject_id AND NOT pactaris.authority_area(target,m.id,r.subject_id,'outcomes') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 END IF;
 -- Resuming starts counting afresh: what happened while paused does not count.
 UPDATE pactaris.automation_rules SET state=next,version=version+1,counting_since=CASE WHEN next='active' AND r.state<>'active' THEN statement_timestamp() ELSE counting_since END
  WHERE household_id=target AND id=r.id;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.automationState',r.id,jsonb_build_object('operationId',body->>'operationId','state',next));
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','applied','ruleId',r.id);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_state(uuid,uuid,uuid,jsonb) FROM PUBLIC;

-- Dry run: how often these fields would have fired over the recorded events of the last 14 days. Changes nothing.
CREATE FUNCTION pactaris.automation_preview(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;f jsonb;e record;since timestamptz;fired integer:=0;matched integer:=0;counted integer;per_day jsonb:='{}';day text;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);f=body->'fields';
 PERFORM pactaris.automation_check(target,m,f);
 since=now()-interval '14 days';
 FOR e IN SELECT * FROM pactaris.automation_events x WHERE x.household_id=target AND x.kind=f->>'trigger' AND x.subject_id=(f->>'subjectId')::uuid
   AND ((f->>'resourceId') IS NULL OR (f->>'resourceId')::uuid IN (x.resource_id,x.parent_id)) AND x.occurred_at>=now()-interval '14 days' ORDER BY x.id LOOP
  matched=matched+1;
  SELECT count(*) INTO counted FROM pactaris.automation_events x WHERE x.household_id=target AND x.kind=f->>'trigger' AND x.subject_id=(f->>'subjectId')::uuid
   AND ((f->>'resourceId') IS NULL OR (f->>'resourceId')::uuid IN (x.resource_id,x.parent_id))
   AND x.occurred_at>=since AND x.occurred_at>e.occurred_at-make_interval(days=>(f->>'windowDays')::integer) AND x.id<=e.id;
  IF counted>=(f->>'threshold')::integer THEN
   day=to_char(e.occurred_at,'YYYY-MM-DD');
   IF coalesce((per_day->>day)::integer,0)<(f->>'dailyLimit')::integer THEN
    fired=fired+1;per_day=per_day||jsonb_build_object(day,coalesce((per_day->>day)::integer,0)+1);since=e.occurred_at+interval '1 microsecond';
   END IF;
  END IF;
 END LOOP;
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','listed',
  'preview',jsonb_build_object('events',matched,'fired',fired,'days',14));
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_preview(uuid,uuid,uuid,jsonb) FROM PUBLIC;

-- Automation notices can be muted like any other kind.
CREATE OR REPLACE FUNCTION pactaris.notice_command(target uuid,instance uuid,actor uuid,operation uuid,action text,payload jsonb,fingerprint text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE h pactaris.households;m pactaris.memberships;items jsonb;unread integer;chosen text[];people uuid[];next_id uuid;
BEGIN
 IF action IS NULL OR action NOT IN ('noticeList','noticeRead','noticePreferences','noticeConfigure') OR fingerprint IS NULL OR fingerprint!~'^[a-f0-9]{64}$' THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='exchange.invalid';
 END IF;
 SELECT * INTO h FROM pactaris.households WHERE id=target AND instance_id=instance AND status<>'closed';
 SELECT * INTO m FROM pactaris.memberships WHERE household_id=target AND id=(payload->>'membershipId')::uuid AND account_id=actor AND status='active';
 IF h.id IS NULL OR m.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='exchange.denied'; END IF;
 IF action IN ('noticePreferences','noticeConfigure') THEN
  IF action='noticeConfigure' THEN
   IF jsonb_typeof(payload->'muted')<>'array' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='exchange.invalid'; END IF;
   SELECT coalesce(array_agg(DISTINCT k ORDER BY k),'{}') INTO chosen FROM jsonb_array_elements_text(payload->'muted') k;
   IF NOT chosen <@ ARRAY['permission','proposal','journal','breach','answered','invited','accepted','ended','delegated','points','habit','purchase','transfer','approval','session','automation']::text[] THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='exchange.invalid'; END IF;
   IF payload ? 'mutedPeople' THEN
    IF jsonb_typeof(payload->'mutedPeople') IS DISTINCT FROM 'array' OR jsonb_array_length(payload->'mutedPeople')>100 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='exchange.invalid'; END IF;
    SELECT coalesce(array_agg(DISTINCT k::uuid ORDER BY k::uuid),'{}') INTO people FROM jsonb_array_elements_text(payload->'mutedPeople') k;
    IF m.id=ANY(people) OR EXISTS(SELECT 1 FROM unnest(people) p WHERE NOT EXISTS(SELECT 1 FROM pactaris.memberships WHERE household_id=target AND id=p AND status='active')) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='exchange.invalid'; END IF;
   END IF;
   INSERT INTO pactaris.notice_preferences(household_id,member_id,muted) VALUES(target,m.id,chosen)
    ON CONFLICT(household_id,member_id) DO UPDATE SET muted=EXCLUDED.muted,version=pactaris.notice_preferences.version+1;
   IF payload ? 'mutedPeople' THEN UPDATE pactaris.notice_preferences SET muted_people=people WHERE household_id=target AND member_id=m.id; END IF;
  END IF;
  RETURN jsonb_build_object('householdId',target,'operationId',operation,'actorMembershipId',m.id,'status',CASE WHEN action='noticePreferences' THEN 'listed' ELSE 'applied' END,
   'muted',to_jsonb(coalesce((SELECT muted FROM pactaris.notice_preferences WHERE household_id=target AND member_id=m.id),'{}'::text[])),
   'mutedPeople',to_jsonb(coalesce((SELECT muted_people FROM pactaris.notice_preferences WHERE household_id=target AND member_id=m.id),'{}'::uuid[])),
   'people',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'name',v.display_name) ORDER BY v.display_name,v.id),'[]'::jsonb) FROM
    (SELECT DISTINCT other.id,other.display_name FROM pactaris.relationship_participants own JOIN pactaris.relationship_participants rp ON rp.household_id=own.household_id AND rp.relationship_id=own.relationship_id
     JOIN pactaris.relationships rel ON rel.household_id=own.household_id AND rel.id=own.relationship_id AND rel.status='active'
     JOIN pactaris.memberships other ON other.household_id=rp.household_id AND other.id=rp.membership_id AND other.status='active'
     WHERE own.household_id=target AND own.membership_id=m.id AND own.decision='accepted' AND rp.decision='accepted' AND other.id<>m.id ORDER BY other.display_name,other.id LIMIT 100) v));
 END IF;
 IF action='noticeList' AND payload ? 'after' AND NOT EXISTS(SELECT 1 FROM pactaris.member_notices WHERE household_id=target AND recipient_id=m.id AND id=(payload->>'after')::uuid) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='exchange.denied'; END IF;
 IF action='noticeRead' THEN
  -- Marking read is idempotent and needs no receipt.
  UPDATE pactaris.member_notices SET read=true WHERE household_id=target AND recipient_id=m.id AND NOT read
   AND (payload->'ids' IS NULL OR jsonb_typeof(payload->'ids')<>'array' OR id::text IN (SELECT jsonb_array_elements_text(payload->'ids')));
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',n.id,'kind',n.kind,'resourceId',n.resource_id,'actorName',NULL,'read',n.read,'createdAt',n.created_at) ORDER BY n.push_seq DESC),'[]'::jsonb) INTO items
  FROM (SELECT * FROM pactaris.member_notices WHERE household_id=target AND recipient_id=m.id AND pactaris.notice_visible(target,m.id,kind,resource_id) AND (NOT(payload ? 'after') OR push_seq<(SELECT push_seq FROM pactaris.member_notices WHERE household_id=target AND recipient_id=m.id AND id=(payload->>'after')::uuid)) ORDER BY push_seq DESC LIMIT 31) n
;
 IF jsonb_array_length(items)=31 THEN next_id=(items->29->>'id')::uuid;items=items-30;END IF;
 SELECT count(*) INTO unread FROM pactaris.member_notices WHERE household_id=target AND recipient_id=m.id AND NOT read AND pactaris.notice_visible(target,m.id,kind,resource_id);
 RETURN jsonb_build_object('householdId',target,'operationId',operation,'actorMembershipId',m.id,'status',CASE WHEN action='noticeList' THEN 'listed' ELSE 'applied' END,
  'notices',items,'unread',unread,'nextCursor',next_id);
END $$;
REVOKE ALL ON FUNCTION pactaris.notice_command(uuid,uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC;

-- Personal export (docs/PERSONAL_EXPORT.md): the rules a person wrote, with their last 100 runs.
ALTER FUNCTION pactaris.account_export_page(uuid,uuid,text,text,integer) RENAME TO account_export_page_before_automation;
CREATE FUNCTION pactaris.account_export_page(instance uuid,account uuid,section text,after text,max_rows integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE members uuid[];rows jsonb;last text;
BEGIN
 IF section IS DISTINCT FROM 'automationRules' THEN RETURN pactaris.account_export_page_before_automation(instance,account,section,after,max_rows); END IF;
 IF instance IS NULL OR account IS NULL OR max_rows NOT BETWEEN 1 AND 25 OR coalesce(length(after),0)>200 THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='account.invalid'; END IF;
 SELECT coalesce(array_agg(m.id),'{}') INTO members FROM pactaris.memberships m JOIN pactaris.households h ON h.id=m.household_id
  WHERE h.instance_id=instance AND m.account_id=account;
 SELECT jsonb_agg(r.row ORDER BY r.k),max(r.k) INTO rows,last FROM (
  SELECT x.household_id::text||':'||x.id::text AS k,jsonb_build_object('householdId',x.household_id,'rule',to_jsonb(x)-'household_id',
    'runs',(SELECT coalesce(jsonb_agg(jsonb_build_object('outcome',u.outcome,'detail',u.detail,'at',u.at) ORDER BY u.at),'[]'::jsonb)
     FROM (SELECT * FROM pactaris.automation_runs WHERE household_id=x.household_id AND rule_id=x.id AND outcome<>'counted' ORDER BY at DESC LIMIT 100) u)) AS row
  FROM pactaris.automation_rules x WHERE x.owner_id=ANY(members) AND x.household_id::text||':'||x.id::text>coalesce(after,'')
  ORDER BY 1 LIMIT max_rows) r;
 rows=coalesce(rows,'[]'::jsonb);
 RETURN jsonb_build_object('section',section,'records',rows,'next',CASE WHEN jsonb_array_length(rows)=max_rows THEN last END);
END $$;
REVOKE ALL ON FUNCTION pactaris.account_export_page(uuid,uuid,text,text,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.account_export_page_before_automation(uuid,uuid,text,text,integer) FROM PUBLIC;

-- Account erasure (docs/ACCOUNT_DELETION.md): rules a person wrote, and rules about them, go with the account.
ALTER FUNCTION pactaris.account_erase_content(uuid,uuid) RENAME TO account_erase_content_before_automation;
CREATE FUNCTION pactaris.account_erase_content(target uuid,account uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE members uuid[];
BEGIN
 SELECT array_agg(id) INTO members FROM pactaris.memberships WHERE household_id=target AND account_id=account;
 IF members IS NOT NULL THEN
  DELETE FROM pactaris.automation_runs u USING pactaris.automation_rules x
   WHERE u.household_id=target AND x.household_id=target AND u.rule_id=x.id AND (x.owner_id=ANY(members) OR x.subject_id=ANY(members));
  DELETE FROM pactaris.automation_rules WHERE household_id=target AND (owner_id=ANY(members) OR subject_id=ANY(members));
  DELETE FROM pactaris.automation_events WHERE household_id=target AND subject_id=ANY(members);
 END IF;
 RETURN pactaris.account_erase_content_before_automation(target,account);
END $$;
REVOKE ALL ON FUNCTION pactaris.account_erase_content(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.account_erase_content_before_automation(uuid,uuid) FROM PUBLIC;
