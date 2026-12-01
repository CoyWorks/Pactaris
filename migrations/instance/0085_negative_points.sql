-- Show the actual available balance, including negative values.
CREATE OR REPLACE FUNCTION pactaris.authority_points(target uuid,member uuid) RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT pactaris.available_reward_points(target,h.instance_id,m.account_id,m.id) FROM pactaris.households h
 JOIN pactaris.memberships m ON m.household_id=h.id AND m.id=member WHERE h.id=target
$$;
CREATE OR REPLACE FUNCTION pactaris.reward_balance(target uuid,instance uuid,actor uuid,member uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 IF NOT EXISTS(SELECT 1 FROM pactaris.memberships m JOIN pactaris.households h ON h.id=m.household_id
  WHERE h.id=target AND h.instance_id=instance AND h.status<>'closed' AND m.id=member AND m.account_id=actor AND m.status='active') THEN
  RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='partner.denied';
 END IF;
 RETURN pactaris.available_reward_points(target,instance,actor,member)::text;
END $$;
-- Set a visible balance through the existing audited adjustment command.
-- All balance writers use the same per-household transaction lock.
CREATE OR REPLACE FUNCTION pactaris.authority_points_set(target uuid,instance uuid,actor uuid,operation uuid,payload jsonb,fingerprint text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships; other pactaris.memberships; h pactaris.households; prior pactaris.authority_receipts;
 visible bigint; available bigint; delta bigint;
BEGIN
 IF fingerprint IS NULL OR fingerprint!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.invalid'; END IF;
 IF jsonb_typeof(payload->'targetBalance') IS DISTINCT FROM 'number' OR coalesce(payload->>'targetBalance','') !~ '^-?(0|[1-9][0-9]{0,4})$' OR abs((payload->>'targetBalance')::integer)>10000 OR coalesce(payload->>'expectedBalance','') !~ '^-?(0|[1-9][0-9]{0,14})$' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.authority.operation.'||operation::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 SELECT * INTO h FROM pactaris.households WHERE id=target AND instance_id=instance AND status<>'closed';
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.denied'; END IF;
 SELECT * INTO m FROM pactaris.memberships WHERE household_id=target AND id=(payload->>'membershipId')::uuid AND account_id=actor AND status='active';
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.denied'; END IF;
 -- A completed operation is retried through the original receipt before comparing balances.
 SELECT * INTO prior FROM pactaris.authority_receipts WHERE operation_id=operation;
 IF FOUND THEN
  RETURN pactaris.authority_command(target,instance,actor,operation,'pointsAdjust',payload||jsonb_build_object('points',1),fingerprint);
 END IF;
 SELECT * INTO other FROM pactaris.memberships WHERE household_id=target AND id=(payload->>'subjectId')::uuid AND status='active';
 IF NOT FOUND OR NOT pactaris.authority_area(target,m.id,other.id,'outcomes') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.denied'; END IF;
 IF h.status<>'active' OR m.safety_paused OR other.safety_paused THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.paused'; END IF;
 IF NOT h.points_enabled THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.conflict'; END IF;
 visible=pactaris.authority_points(target,other.id);
 IF visible::text IS DISTINCT FROM payload->>'expectedBalance' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.conflict'; END IF;
 available=pactaris.available_reward_points(target,instance,other.account_id,other.id);
 delta=(payload->>'targetBalance')::bigint-available;
 IF delta=0 OR abs(delta)>10000 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.invalid'; END IF;
 RETURN pactaris.authority_command(target,instance,actor,operation,'pointsAdjust',payload||jsonb_build_object('points',delta),fingerprint);
END $$;
REVOKE ALL ON FUNCTION pactaris.authority_points_set(uuid,uuid,uuid,uuid,jsonb,text) FROM PUBLIC;
