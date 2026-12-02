-- A sub's blocked activities also stop manual points (AGENTS.md: "Pause, stop, blocked activities and ending a
-- link always win"). punishmentGive already refused a sub who blocked 'consequence', and automation maps
-- giving points to 'reward' and taking points to 'consequence' (docs/AUTOMATION.md). The manual pointsAdjust
-- command, and pointsSet which goes through it, did not check blocks at all. This wrapper applies the same
-- mapping. A retry of an operation that already applied still gets its original answer. Nothing is copied.
ALTER FUNCTION pactaris.authority_command(uuid,uuid,uuid,uuid,text,jsonb,text) RENAME TO authority_command_before_blocks;
CREATE FUNCTION pactaris.authority_command(target uuid,instance uuid,actor uuid,operation uuid,action text,payload jsonb,fingerprint text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE blocked text;
BEGIN
 -- Malformed input is left to the command's own validation.
 IF action='pointsAdjust' AND NOT EXISTS(SELECT 1 FROM pactaris.authority_receipts WHERE operation_id=operation)
  AND payload->>'subjectId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND payload->>'points' ~ '^-?[0-9]{1,9}$' THEN
  blocked=CASE WHEN (payload->>'points')::integer<0 THEN 'consequence' ELSE 'reward' END;
  IF EXISTS(SELECT 1 FROM pactaris.personal_limits l WHERE l.household_id=target AND l.membership_id=(payload->>'subjectId')::uuid
    AND coalesce(l.limits->'blockedActivities','[]'::jsonb)?blocked) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='authority.paused';
  END IF;
 END IF;
 RETURN pactaris.authority_command_before_blocks(target,instance,actor,operation,action,payload,fingerprint);
END $$;
REVOKE ALL ON FUNCTION pactaris.authority_command(uuid,uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.authority_command_before_blocks(uuid,uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC;
