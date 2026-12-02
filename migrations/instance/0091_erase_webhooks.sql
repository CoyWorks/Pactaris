-- Account deletion clears the member's integration data explicitly (code review, 2 December 2026, finding 10).
-- Until now this relied on the membership status triggers (webhook_member_fence, integration_owner_fence).
-- The same clean-up now also runs inside account_erase_content itself, so erasure does not depend on the
-- order or presence of those triggers. It does what the triggers do: app destinations are archived and
-- their sealed settings, name and recipient removed; queued deliveries are cancelled and every payload is
-- dropped; automation events lose their webhook context. Operator destinations are managed by the
-- operator's file and stay. Nothing is copied: the previous function is wrapped.
ALTER FUNCTION pactaris.account_erase_content(uuid,uuid) RENAME TO account_erase_content_before_webhooks;
CREATE FUNCTION pactaris.account_erase_content(target uuid,account uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE members uuid[];
BEGIN
 SELECT array_agg(id) INTO members FROM pactaris.memberships WHERE household_id=target AND account_id=account;
 IF members IS NOT NULL THEN
  UPDATE pactaris.webhook_deliveries SET state=CASE WHEN state IN ('pending','sending') THEN 'cancelled' ELSE state END,payload=NULL
   WHERE household_id=target AND (owner_id=ANY(members) OR subject_id=ANY(members));
  UPDATE pactaris.webhook_destinations SET enabled=false,archived=true,sealed_config=NULL,name=id::text,recipient=''
   WHERE household_id=target AND owner_id=ANY(members) AND managed_by='app';
  UPDATE pactaris.automation_events SET webhook_context=NULL
   WHERE household_id=target AND (subject_id=ANY(members) OR webhook_context->'creator'->>'membershipId'=ANY(members::text[]));
 END IF;
 RETURN pactaris.account_erase_content_before_webhooks(target,account);
END $$;
REVOKE ALL ON FUNCTION pactaris.account_erase_content(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.account_erase_content_before_webhooks(uuid,uuid) FROM PUBLIC;
