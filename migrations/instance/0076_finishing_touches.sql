-- Finishing touches (owner request, 28 November 2026; docs/PLANNER.md, docs/PLAY_SESSIONS.md):
-- 1. One-time rituals and check-ins can be dragged to another day in the calendar, by the person who wrote them.
-- 2. Play sessions get a reminder notice an hour before they start, for the writer and every linked member who may
--    view the session. The notice carries no title or other content.

-- 1. Moving a one-time routine ---------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION pactaris.planner_read(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE h pactaris.households;m pactaris.memberships;person uuid;first date;last date;zone text;today date;self boolean;
 items jsonb;people jsonb;
BEGIN
 SELECT * INTO h FROM pactaris.households WHERE id=target AND instance_id=instance AND status<>'closed';
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 SELECT * INTO m FROM pactaris.memberships WHERE household_id=target AND id=(body->>'membershipId')::uuid AND account_id=actor AND status='active';
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 zone=coalesce(body->>'timeZone',h.time_zone);
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone) OR body->>'from' IS NULL
  OR coalesce((body->>'days')::int,0) NOT BETWEEN 1 AND 42 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 first=(body->>'from')::date;last=first+(body->>'days')::int-1;today=(now() AT TIME ZONE zone)::date;
 person=coalesce((body->>'personId')::uuid,m.id);self=person=m.id;
 IF NOT self AND NOT EXISTS(SELECT 1 FROM pactaris.memberships WHERE household_id=target AND id=person AND status='active')
  THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 IF NOT self AND NOT pactaris.authority_area(target,m.id,person,'tasks') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;

 WITH days AS (SELECT d::date AS day FROM generate_series(first::timestamp,last::timestamp,interval '1 day') d),
 weeks AS (SELECT greatest(w::date,first) AS day,w::date AS week FROM generate_series(date_trunc('week',first::timestamp),last::timestamp,interval '7 days') w),
 rows AS (
  -- Private tasks with a due time (creator only).
  SELECT 'task' AS kind,t.id AS id,(t.due_at AT TIME ZONE zone)::date AS day,t.due_at AS at,t.title AS title,t.state AS state,
   (t.state='open' AND t.due_at<now()) AS overdue,false AS projected,false AS on_break,pactaris.calendar_is_hidden(target,t.id,t.personal_series_id) AS hidden
   FROM pactaris.tasks t WHERE self AND t.household_id=target AND t.creator_membership_id=m.id AND t.due_at IS NOT NULL AND t.state<>'archived'
   AND (t.due_at AT TIME ZONE zone)::date BETWEEN first AND last
  UNION ALL
  -- Future occurrences of private repeating tasks that the worker has not created yet.
  SELECT 'taskSeries',s.id,d.day,pactaris.task_occurrence_at(s.schedule,d.day),s.fields->>'title','planned',false,true,false,pactaris.calendar_is_hidden(target,s.id,NULL::uuid)
   FROM pactaris.personal_task_series s JOIN days d ON d.day>=today
   WHERE self AND s.household_id=target AND s.creator_id=m.id AND s.state='active'
   AND pactaris.task_occurrence_at(s.schedule,d.day) IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM pactaris.tasks x WHERE x.household_id=target AND x.personal_series_id=s.id AND x.personal_occurrence_date=d.day)
  UNION ALL
  -- Dom/sub tasks assigned to this person: due time, else the time it becomes available.
  SELECT 'partnerTask',t.id,(coalesce((t.fields->>'dueAt')::timestamptz,t.available_at) AT TIME ZONE zone)::date,
   coalesce((t.fields->>'dueAt')::timestamptz,t.available_at),t.fields->>'title',t.state,
   (t.state IN ('assigned','offered','accepted','in_progress','changes_requested') AND (t.fields->>'dueAt')::timestamptz<now()),false,false,pactaris.calendar_is_hidden(target,t.id,t.series_id)
   FROM pactaris.partner_tasks t WHERE t.household_id=target AND t.assignee_id=person AND t.state NOT IN ('declined','cancelled')
   AND coalesce((t.fields->>'dueAt')::timestamptz,t.available_at) IS NOT NULL
   AND (coalesce((t.fields->>'dueAt')::timestamptz,t.available_at) AT TIME ZONE zone)::date BETWEEN first AND last
  UNION ALL
  -- Future occurrences of Dom/sub task series that the worker has not created yet.
  SELECT 'partnerSeries',s.id,d.day,pactaris.task_occurrence_at(s.schedule,d.day),s.fields->>'title','planned',false,true,false,pactaris.calendar_is_hidden(target,s.id,NULL::uuid)
   FROM pactaris.task_series s JOIN days d ON d.day>=today
   WHERE s.household_id=target AND s.assignee_id=person AND s.state='active'
   AND pactaris.task_occurrence_at(s.schedule,d.day) IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM pactaris.partner_tasks x WHERE x.household_id=target AND x.series_id=s.id AND x.occurrence_date=d.day)
  UNION ALL
  -- Daily habits a Dom set, on their weekdays; a planned break shows as such. Past days carry their result.
  SELECT 'habit',a.id,d.day,NULL::timestamptz,a.title,coalesce(r.result,'planned'),false,d.day>=today,
   pactaris.habit_break_overlap(a.breaks,d.day,d.day),pactaris.calendar_is_hidden(target,a.id,NULL::uuid)
   FROM pactaris.authority_habits a JOIN days d ON d.day>=(a.created_at AT TIME ZONE zone)::date
   LEFT JOIN pactaris.authority_habit_results r ON r.household_id=a.household_id AND r.habit_id=a.id AND r.period_start=d.day
   WHERE a.household_id=target AND a.subject_id=person AND a.state='active' AND a.period='daily'
   AND extract(isodow FROM d.day)::smallint=ANY(a.weekdays)
  UNION ALL
  -- Weekly habits a Dom set: once per week, on its first day in the range.
  SELECT 'habit',a.id,w.day,NULL::timestamptz,a.title,coalesce(r.result,'planned'),false,w.week>=date_trunc('week',today)::date,
   pactaris.habit_break_overlap(a.breaks,w.week,w.week+6),pactaris.calendar_is_hidden(target,a.id,NULL::uuid)
   FROM pactaris.authority_habits a JOIN weeks w ON w.week+6>=(a.created_at AT TIME ZONE zone)::date
   LEFT JOIN pactaris.authority_habit_results r ON r.household_id=a.household_id AND r.habit_id=a.id AND r.period_start=w.week
   WHERE a.household_id=target AND a.subject_id=person AND a.state='active' AND a.period='weekly'
  UNION ALL
  -- The viewer's own habits, rituals and check-ins (Routines), from their current revision. A one-time ritual or
  -- check-in has state 'once': the calendar offers to move it.
  SELECT CASE r.kind WHEN 'habit' THEN 'routineHabit' WHEN 'ritual' THEN 'ritual' ELSE 'checkin' END,r.id,d.day,NULL::timestamptz,v.fields->>'title',
   CASE WHEN v.fields->>'period'='once' THEN 'once' ELSE 'planned' END,false,true,false,pactaris.calendar_is_hidden(target,r.id,NULL::uuid)
   FROM pactaris.routines r JOIN pactaris.routine_revisions v ON v.household_id=r.household_id AND v.routine_id=r.id AND v.revision=r.revision
   JOIN days d ON true
   WHERE self AND r.household_id=target AND r.creator_membership_id=m.id AND r.state='active'
   AND ((v.fields->>'period'='daily' AND (NOT v.fields ? 'weekdays' OR v.fields->'weekdays' @> to_jsonb(extract(isodow FROM d.day)::int)))
    OR (v.fields->>'period'='once' AND (v.fields->>'date')::date=d.day)
    OR (v.fields->>'period'='weekly' AND (d.day=first OR extract(isodow FROM d.day)=1)))
  UNION ALL
  -- Play sessions in the viewer's own calendar: their own, and those they are linked to and may view.
  SELECT 'session',p.id,(p.starts_at AT TIME ZONE zone)::date,p.starts_at,p.title,CASE WHEN p.owner_id=m.id THEN 'planned' ELSE 'shared' END,false,false,false,pactaris.calendar_is_hidden(target,p.id,NULL::uuid)
   FROM pactaris.play_sessions p
   WHERE self AND p.household_id=target AND pactaris.play_session_access(target,p.id,m.id) IN ('owner','view','edit')
   AND (p.starts_at AT TIME ZONE zone)::date BETWEEN first AND last
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind',x.kind,'id',x.id,'day',to_char(x.day,'YYYY-MM-DD'),'at',x.at,'title',x.title,'state',x.state,
   'overdue',x.overdue,'projected',x.projected,'onBreak',x.on_break,'hidden',x.hidden,
   'minutes',CASE WHEN x.kind='session' THEN (SELECT s.duration_minutes FROM pactaris.play_sessions s WHERE s.household_id=target AND s.id=x.id) END) ORDER BY x.day,x.at NULLS FIRST,x.title,x.id),'[]'::jsonb) INTO items
  FROM (SELECT * FROM rows WHERE title IS NOT NULL ORDER BY day,at NULLS FIRST,title,id LIMIT 600) x;

 SELECT coalesce(jsonb_agg(jsonb_build_object('id',o.id,'name',o.display_name,'self',o.id=m.id) ORDER BY o.id<>m.id,o.display_name,o.id),'[]'::jsonb) INTO people
  FROM pactaris.memberships o WHERE o.household_id=target AND o.status='active'
  AND (o.id=m.id OR pactaris.authority_area(target,m.id,o.id,'tasks'));

 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','listed',
  'planner',jsonb_build_object('from',to_char(first,'YYYY-MM-DD'),'days',(body->>'days')::int,'timeZone',zone,'personId',person,'people',people,'items',items));
END $$;
REVOKE ALL ON FUNCTION pactaris.planner_read(uuid,uuid,uuid,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pactaris.planner_move(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE h pactaris.households;m pactaris.memberships;s pactaris.play_sessions;zone text;day date;t pactaris.tasks;p pactaris.partner_tasks;due timestamptz;moved timestamptz;
 r pactaris.routines;v pactaris.routine_revisions;
BEGIN
 SELECT * INTO h FROM pactaris.households WHERE id=target AND instance_id=instance AND status<>'closed';
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 SELECT * INTO m FROM pactaris.memberships WHERE household_id=target AND id=(body->>'membershipId')::uuid AND account_id=actor AND status='active';
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 -- Moving is a change: a paused dynamic or a personal pause stops it, as for any edit.
 IF h.status<>'active' OR m.safety_paused THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.paused'; END IF;
 zone=body->>'timeZone';
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone) OR body->>'day' IS NULL THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 day=(body->>'day')::date;
 IF day<(now() AT TIME ZONE zone)::date THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 IF body->>'kind'='task' THEN
  SELECT * INTO t FROM pactaris.tasks WHERE household_id=target AND id=(body->>'itemId')::uuid AND creator_membership_id=m.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  IF t.state<>'open' OR t.personal_series_id IS NOT NULL OR t.due_at IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
  due=t.due_at;
  moved=(day+(due AT TIME ZONE zone)::time) AT TIME ZONE zone;
  IF moved<>due THEN
   UPDATE pactaris.tasks SET due_at=moved,version=version+1,updated_at=statement_timestamp() WHERE household_id=target AND id=t.id;
  END IF;
 ELSIF body->>'kind'='partnerTask' THEN
  SELECT * INTO p FROM pactaris.partner_tasks WHERE household_id=target AND id=(body->>'itemId')::uuid AND creator_id=m.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  IF p.state IN ('done','declined','cancelled') OR p.series_id IS NOT NULL OR p.fields->>'dueAt' IS NULL THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
  due=(p.fields->>'dueAt')::timestamptz;
  moved=(day+(due AT TIME ZONE zone)::time) AT TIME ZONE zone;
  IF moved<>due THEN
   UPDATE pactaris.partner_tasks SET fields=jsonb_set(fields,'{dueAt}',to_jsonb(to_char(moved AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))),version=version+1
    WHERE household_id=target AND id=p.id;
   INSERT INTO pactaris.partner_events(household_id,task_id,version,action,actor_id,note) VALUES(target,p.id,p.version+1,'partnerMove',m.id,'');
   -- A reminder that was already sent for the old date is due again for the new one.
   UPDATE pactaris.task_reminder_jobs SET finished=false,due_at=moved,run_after=greatest(moved-interval '1 hour',now())
    WHERE household_id=target AND task_id=p.id AND moved>now();
  END IF;
 ELSIF body->>'kind'='session' THEN
  -- Only the person who wrote the session moves it; the plan horizon does not apply to sessions.
  SELECT * INTO s FROM pactaris.play_sessions WHERE household_id=target AND id=(body->>'itemId')::uuid AND owner_id=m.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  moved=(day+(s.starts_at AT TIME ZONE zone)::time) AT TIME ZONE zone;
  IF moved<>s.starts_at THEN
   UPDATE pactaris.play_sessions SET starts_at=moved,version=version+1,updated_at=statement_timestamp() WHERE household_id=target AND id=s.id;
  END IF;
 ELSIF body->>'kind'='routine' THEN
  -- A one-time ritual or check-in, by the person who wrote it. Moving writes a new revision with the new date and
  -- keeps the routine's state; the plan horizon and frozen checks on revisions apply as for any edit. Once a
  -- response is recorded for the current revision the day has happened: it is not moved.
  SELECT * INTO r FROM pactaris.routines WHERE household_id=target AND id=(body->>'itemId')::uuid AND creator_membership_id=m.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  SELECT * INTO v FROM pactaris.routine_revisions WHERE household_id=target AND routine_id=r.id AND revision=r.revision;
  IF r.state='archived' OR v.fields->>'period' IS DISTINCT FROM 'once'
   OR EXISTS(SELECT 1 FROM pactaris.progress_events e WHERE e.household_id=target AND e.routine_id=r.id AND e.revision=r.revision AND e.reversed_at IS NULL) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
  IF (v.fields->>'date')::date<>day THEN
   UPDATE pactaris.routines SET revision=revision+1,version=version+1 WHERE household_id=target AND id=r.id RETURNING * INTO r;
   INSERT INTO pactaris.routine_revisions(household_id,routine_id,revision,fields) VALUES(target,r.id,r.revision,jsonb_set(v.fields,'{date}',to_jsonb(to_char(day,'YYYY-MM-DD'))));
  END IF;
 ELSE
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid';
 END IF;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.plannerMove',(body->>'itemId')::uuid,jsonb_build_object('operationId',body->>'operationId','kind',body->>'kind'));
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','applied');
END $$;
REVOKE ALL ON FUNCTION pactaris.planner_move(uuid,uuid,uuid,jsonb) FROM PUBLIC;

-- 2. Play-session reminders -------------------------------------------------------------------------------------

ALTER TABLE pactaris.play_sessions ADD COLUMN reminded_at timestamptz;
-- A session moved to another time is due for a reminder again.
CREATE FUNCTION pactaris.play_session_reschedule() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 IF NEW.starts_at IS DISTINCT FROM OLD.starts_at THEN NEW.reminded_at=NULL; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pactaris.play_session_reschedule() FROM PUBLIC;
CREATE TRIGGER play_session_reschedule BEFORE UPDATE OF starts_at ON pactaris.play_sessions FOR EACH ROW EXECUTE FUNCTION pactaris.play_session_reschedule();
CREATE INDEX play_sessions_reminder_due ON pactaris.play_sessions(starts_at) WHERE reminded_at IS NULL;

ALTER TABLE pactaris.member_notices DROP CONSTRAINT member_notices_kind_check;
ALTER TABLE pactaris.member_notices
 ADD CONSTRAINT member_notices_kind_check CHECK(kind IN ('permission','proposal','journal','breach','answered','invited','accepted','ended','delegated','points','habit','purchase','transfer','approval','session'));

-- A session notice stays visible while the recipient may still see the session.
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
  ELSE false END
$$;
REVOKE ALL ON FUNCTION pactaris.notice_visible(uuid,uuid,text,uuid) FROM PUBLIC;

-- A linked member is not pushed about a session while its writer is paused; the writer's own reminder is theirs.
CREATE OR REPLACE FUNCTION pactaris.notice_push_visible(target uuid,recipient uuid,notice_kind text,resource uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT pactaris.notice_visible(target,recipient,notice_kind,resource) AND CASE
  WHEN notice_kind='habit' THEN EXISTS (
   SELECT 1 FROM pactaris.authority_habits h JOIN pactaris.memberships holder ON holder.household_id=h.household_id AND holder.id=h.holder_id
   WHERE h.household_id=target AND h.id=resource AND holder.status='active' AND NOT holder.safety_paused)
  WHEN notice_kind='approval' THEN EXISTS (
   SELECT 1 FROM pactaris.partner_tasks t JOIN pactaris.memberships creator ON creator.household_id=t.household_id AND creator.id=t.creator_id
    JOIN pactaris.memberships assignee ON assignee.household_id=t.household_id AND assignee.id=t.assignee_id
   WHERE t.household_id=target AND t.id=resource AND creator.status='active' AND NOT creator.safety_paused AND assignee.status='active' AND NOT assignee.safety_paused)
  WHEN notice_kind='session' THEN EXISTS (
   SELECT 1 FROM pactaris.play_sessions p JOIN pactaris.memberships o ON o.household_id=p.household_id AND o.id=p.owner_id
   WHERE p.household_id=target AND p.id=resource AND (p.owner_id=recipient OR NOT o.safety_paused))
  ELSE true END
$$;
REVOKE ALL ON FUNCTION pactaris.notice_push_visible(uuid,uuid,text,uuid) FROM PUBLIC;

-- Sessions starting within the next hour that have not been reminded yet. Each recipient gets a notice without
-- an actor (a system reminder); muting the 'session' kind stops it. Returns whether anything was processed.
CREATE FUNCTION pactaris.run_session_reminders(instance uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE s pactaris.play_sessions;who uuid;any_done boolean:=false;
BEGIN
 FOR s IN SELECT p.* FROM pactaris.play_sessions p JOIN pactaris.households h ON h.id=p.household_id
  WHERE h.instance_id=instance AND h.status<>'closed' AND p.reminded_at IS NULL AND p.starts_at>now() AND p.starts_at<=now()+interval '1 hour'
  ORDER BY p.starts_at,p.id LIMIT 32 LOOP
  IF NOT pg_try_advisory_xact_lock(hashtextextended('pactaris.household.'||s.household_id::text,0)) THEN CONTINUE; END IF;
  UPDATE pactaris.play_sessions SET reminded_at=now() WHERE household_id=s.household_id AND id=s.id AND reminded_at IS NULL;
  IF NOT FOUND THEN CONTINUE; END IF;
  any_done=true;
  FOR who IN SELECT s.owner_id UNION SELECT l.membership_id FROM pactaris.play_session_members l WHERE l.household_id=s.household_id AND l.session_id=s.id LOOP
   IF coalesce(pactaris.play_session_access(s.household_id,s.id,who),'none') IN ('owner','view','edit') THEN
    PERFORM pactaris.notice(s.household_id,who,NULL::uuid,'session',s.id);
   END IF;
  END LOOP;
 END LOOP;
 RETURN any_done;
END $$;
REVOKE ALL ON FUNCTION pactaris.run_session_reminders(uuid) FROM PUBLIC;

-- Session reminders can be muted like any other kind.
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
   IF NOT chosen <@ ARRAY['permission','proposal','journal','breach','answered','invited','accepted','ended','delegated','points','habit','purchase','transfer','approval','session']::text[] THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='exchange.invalid'; END IF;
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
