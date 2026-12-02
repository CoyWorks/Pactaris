-- A paused or ended relationship stops points and punishments (code review, 2 December 2026, finding 1).
-- AGENTS.md: "Pause, stop, blocked activities and ending a link always win." A relationship hold
-- (relationship_holds.paused) already stopped item rules, webhooks and the activity guard, but not
-- standalone automation rules nor the manual pointsAdjust / punishmentGive commands.
-- Both now refuse while the relationship that carries the Dom right is paused or no longer active.
-- Both paths gain a thin wrapper here; nothing is copied.

-- Whether the relationship behind holder's right over subject is paused or ended. For a delegated Dom it is
-- the relationship of the link that delegated the right. Without any pair there is no relationship to
-- hold, and authority_area alone decides.
CREATE FUNCTION pactaris.authority_held(target uuid,holder uuid,subject uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM pactaris.authority_pairs p JOIN pactaris.relationships rel ON rel.household_id=p.household_id AND rel.id=p.relationship_id
  WHERE p.household_id=target AND p.subject_id=subject
   AND (p.holder_id=holder OR p.holder_id IN (SELECT l.dom_id FROM pactaris.authority_delegations d
     JOIN pactaris.authority_links l ON l.household_id=d.household_id AND l.id=d.link_id
     WHERE d.household_id=target AND d.delegate_id=holder AND d.state='active' AND l.sub_id=subject))
   AND (rel.status<>'active' OR EXISTS(SELECT 1 FROM pactaris.relationship_holds h WHERE h.household_id=p.household_id AND h.relationship_id=p.relationship_id AND h.paused)))
$$;
REVOKE ALL ON FUNCTION pactaris.authority_held(uuid,uuid,uuid) FROM PUBLIC;

-- Automation: a run that would act across a held relationship is recorded as 'paused', like a personal pause.
ALTER FUNCTION pactaris.automation_apply(pactaris.automation_rules,pactaris.automation_events) RENAME TO automation_apply_before_holds;
CREATE FUNCTION pactaris.automation_apply(r pactaris.automation_rules,e pactaris.automation_events) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 IF r.owner_id<>r.subject_id AND pactaris.authority_held(r.household_id,r.owner_id,r.subject_id) THEN RETURN 'paused'; END IF;
 RETURN pactaris.automation_apply_before_holds(r,e);
END $$;
REVOKE ALL ON FUNCTION pactaris.automation_apply(pactaris.automation_rules,pactaris.automation_events) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.automation_apply_before_holds(pactaris.automation_rules,pactaris.automation_events) FROM PUBLIC;

-- Manual points and punishments (and the exact-balance command, which goes through pointsAdjust).
-- A retry of an operation that already applied still gets its original answer.
ALTER FUNCTION pactaris.authority_command(uuid,uuid,uuid,uuid,text,jsonb,text) RENAME TO authority_command_before_holds;
CREATE FUNCTION pactaris.authority_command(target uuid,instance uuid,actor uuid,operation uuid,action text,payload jsonb,fingerprint text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE member uuid;
BEGIN
 IF action IN ('pointsAdjust','punishmentGive') AND NOT EXISTS(SELECT 1 FROM pactaris.authority_receipts WHERE operation_id=operation) THEN
  -- Malformed IDs are left to the command's own validation.
  IF payload->>'membershipId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND payload->>'subjectId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
   SELECT id INTO member FROM pactaris.memberships WHERE household_id=target AND id=(payload->>'membershipId')::uuid AND account_id=actor AND status='active';
  END IF;
  IF member IS NOT NULL AND pactaris.authority_held(target,member,(payload->>'subjectId')::uuid) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.paused'; END IF;
 END IF;
 RETURN pactaris.authority_command_before_holds(target,instance,actor,operation,action,payload,fingerprint);
END $$;
REVOKE ALL ON FUNCTION pactaris.authority_command(uuid,uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.authority_command_before_holds(uuid,uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC;
