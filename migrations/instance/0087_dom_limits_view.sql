-- A Dom reads their sub's limits (owner decision, 2 December 2026; docs/CONSENT_SAFETY.md).
-- * Read-only. Only the person themselves edits their limits.
-- * Every member who holds a Dom right over the person (any of manage, tasks, approve, outcomes; through a
--   link or a delegation) may read: safeword/signal, hard and soft limits, aftercare and blocked activities.
-- * Visible by default; the person hides any field from their Doms, and sees who can read it.
-- * Household administration alone still gives no access. Reading works during a pause too: the safeword
--   matters most then. Each read is audited without its content.

ALTER TABLE pactaris.personal_limits ADD COLUMN hidden_from_doms text[] NOT NULL DEFAULT '{}'
 CHECK(hidden_from_doms<@ARRAY['hard','soft','signal','aftercare','blockedActivities']::text[]);

-- Whether a member holds any Dom right over another (a link or a delegation, any area).
CREATE FUNCTION pactaris.limits_reader(target uuid,viewer uuid,subject uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT viewer<>subject AND (pactaris.authority_area(target,viewer,subject,'manage') OR pactaris.authority_area(target,viewer,subject,'tasks')
  OR pactaris.authority_area(target,viewer,subject,'approve') OR pactaris.authority_area(target,viewer,subject,'outcomes'))
$$;
REVOKE ALL ON FUNCTION pactaris.limits_reader(uuid,uuid,uuid) FROM PUBLIC;

-- The view for one person: your own sharing settings and readers, or a sub's visible fields.
CREATE FUNCTION pactaris.limits_view_json(target uuid,viewer uuid,subject uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE l jsonb;hidden text[];
BEGIN
 SELECT p.limits,p.hidden_from_doms INTO l,hidden FROM pactaris.personal_limits p WHERE p.household_id=target AND p.membership_id=subject;
 l=coalesce(l,'{"hard":"","soft":"","signal":"","aftercare":"","blockedActivities":[]}'::jsonb);hidden=coalesce(hidden,'{}');
 IF viewer=subject THEN
  RETURN jsonb_build_object('self',true,'subjectId',subject,'hidden',to_jsonb(hidden),
   'readers',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',o.id,'name',o.display_name) ORDER BY o.display_name,o.id),'[]'::jsonb)
    FROM pactaris.memberships o WHERE o.household_id=target AND o.status='active' AND pactaris.limits_reader(target,o.id,subject)));
 END IF;
 RETURN jsonb_build_object('self',false,'subjectId',subject,'hidden',to_jsonb(hidden),
  'fields',(SELECT coalesce(jsonb_object_agg(k,l->k),'{}'::jsonb) FROM unnest(ARRAY['hard','soft','signal','aftercare','blockedActivities']) k WHERE NOT k=ANY(hidden)));
END $$;
REVOKE ALL ON FUNCTION pactaris.limits_view_json(uuid,uuid,uuid) FROM PUBLIC;

CREATE FUNCTION pactaris.limits_view(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;subject uuid;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);subject=coalesce((body->>'subjectId')::uuid,m.id);
 IF subject<>m.id THEN
  IF NOT EXISTS(SELECT 1 FROM pactaris.memberships WHERE household_id=target AND id=subject AND status='active') OR NOT pactaris.limits_reader(target,m.id,subject) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
   VALUES(target,gen_random_uuid(),actor,'workspace.limitsView',subject,'{}');
 END IF;
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','listed','limitsView',pactaris.limits_view_json(target,m.id,subject));
END $$;
REVOKE ALL ON FUNCTION pactaris.limits_view(uuid,uuid,uuid,jsonb) FROM PUBLIC;

-- Hide fields from your Doms, or show them again. Never refused for a pause: it only narrows what others read.
CREATE FUNCTION pactaris.limits_sharing(target uuid,instance uuid,actor uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;hidden text[];
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);
 IF jsonb_typeof(body->'hidden')<>'array' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 SELECT coalesce(array_agg(DISTINCT x ORDER BY x),'{}') INTO hidden FROM jsonb_array_elements_text(body->'hidden') x;
 IF NOT hidden<@ARRAY['hard','soft','signal','aftercare','blockedActivities']::text[] THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 INSERT INTO pactaris.personal_limits(household_id,membership_id,hidden_from_doms) VALUES(target,m.id,hidden)
  ON CONFLICT(household_id,membership_id) DO UPDATE SET hidden_from_doms=excluded.hidden_from_doms;
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters)
  VALUES(target,gen_random_uuid(),actor,'workspace.limitsSharing',m.id,jsonb_build_object('operationId',body->>'operationId','hidden',to_jsonb(hidden)));
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','applied','limitsView',pactaris.limits_view_json(target,m.id,m.id));
END $$;
REVOKE ALL ON FUNCTION pactaris.limits_sharing(uuid,uuid,uuid,jsonb) FROM PUBLIC;
