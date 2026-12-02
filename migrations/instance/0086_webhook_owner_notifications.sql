-- Webhook notifications are the sender's own (owner decision, 2 December 2026; docs/WEBHOOKS.md).
-- Everyone sets up their own destinations and notifications. Sending a notification about a task or habit
-- does not need an approval from the other people involved: a Dom may send "my sub finished / missed a task"
-- to their own Discord. The sub still sees every rule about them (Automations → Rules about you) and the
-- delivery history, so nothing is covert. What may never leave: proof photos and videos, private
-- reflections, agreements, limits and play sessions. The payload is built only from tasks and assigned
-- habits (webhook_capture, 0082), so none of those can enter it; tests assert this.
-- Every other check stays: pause, stop, ended or paused relationship, current authority, blocked
-- activities, plan freeze, source lifecycle and the destination's relationship scope.

-- The 0082 rule check without the two approval rows: the destination must be the rule writer's own and enabled.
CREATE OR REPLACE FUNCTION pactaris.webhook_allowed_before_destinations(r pactaris.automation_rules) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT r.state='active' AND r.action_kind='webhook' AND pactaris.automation_within_plan(r.household_id,r.id)
  AND EXISTS(SELECT 1 FROM pactaris.households WHERE id=r.household_id AND status='active')
  AND NOT EXISTS(SELECT 1 FROM pactaris.memberships WHERE household_id=r.household_id AND id IN (r.owner_id,r.subject_id) AND (status<>'active' OR safety_paused))
  AND (r.owner_id=r.subject_id OR (pactaris.authority_area(r.household_id,r.owner_id,r.subject_id,'outcomes') AND EXISTS(SELECT 1 FROM pactaris.authority_pairs p JOIN pactaris.relationships rel ON rel.household_id=p.household_id AND rel.id=p.relationship_id WHERE p.household_id=r.household_id AND p.holder_id=r.owner_id AND p.subject_id=r.subject_id AND rel.status='active')))
  AND EXISTS(SELECT 1 FROM pactaris.webhook_destinations d WHERE d.household_id=r.household_id AND d.id=r.webhook_id AND d.enabled AND d.owner_id=r.owner_id)
  AND NOT EXISTS(SELECT 1 FROM pactaris.personal_limits WHERE household_id=r.household_id AND membership_id IN (r.owner_id,r.subject_id) AND coalesce(limits->'blockedActivities','[]'::jsonb)?'task')
  AND NOT EXISTS(SELECT 1 FROM pactaris.plan_freezable(r.household_id) p WHERE p.item=r.attached_id AND p.frozen)
  AND NOT EXISTS(SELECT 1 FROM pactaris.authority_pairs p JOIN pactaris.relationship_holds h ON h.household_id=p.household_id AND h.relationship_id=p.relationship_id WHERE p.household_id=r.household_id AND p.holder_id=r.owner_id AND p.subject_id=r.subject_id AND h.paused)
$$;
REVOKE ALL ON FUNCTION pactaris.webhook_allowed_before_destinations(pactaris.automation_rules) FROM PUBLIC;

-- Earlier approvals have no meaning any more. Without rows, the approval-time check in
-- automation_apply_before_conditions (0082) can never hold an event back.
DELETE FROM pactaris.webhook_consents;

-- Listing: only your own destinations, plus the delivery history you are part of (as writer or as the
-- person a notification was about).
CREATE OR REPLACE FUNCTION pactaris.webhook_command(target uuid,instance uuid,actor uuid,body jsonb,change_consent boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;d pactaris.webhook_destinations;dest jsonb;history jsonb;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 -- Owner decision, 2 December 2026: no sharing approvals any more. A stale client asking for one is refused.
 IF change_consent THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'origin',x.origin,'ownerId',x.owner_id,'mine',x.owner_id=m.id,'kind',x.kind,'version',x.version::text,'managedBy',x.managed_by,'enabled',x.enabled,'relationshipId',x.relationship_id,'recipient',x.recipient) ORDER BY x.name),'[]') INTO dest
 FROM pactaris.webhook_destinations x WHERE x.household_id=target AND NOT x.archived AND x.owner_id=m.id;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'destinationId',x.destination_id,'ruleId',x.rule_id,'state',x.state,'attempts',x.attempts,'httpStatus',x.http_status,'createdAt',x.created_at,'isTest',x.is_test) ORDER BY x.created_at DESC),'[]') INTO history
 FROM (SELECT * FROM pactaris.webhook_deliveries WHERE household_id=target AND m.id IN (owner_id,subject_id) ORDER BY created_at DESC LIMIT 50) x;
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status','listed','webhooks',jsonb_build_object('destinations',dest,'deliveries',history,'relationships',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'name',r.label) ORDER BY r.label),'[]'::jsonb) FROM pactaris.relationships r WHERE r.household_id=target AND pactaris.integration_relationship(target,r.id,m.id,m.id))));
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_command(uuid,uuid,uuid,jsonb,boolean) FROM PUBLIC;
