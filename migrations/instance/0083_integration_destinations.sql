-- In-app, relationship-scoped destinations. Encrypted connection settings never enter browser listings.
ALTER TABLE pactaris.webhook_destinations ADD COLUMN managed_by text NOT NULL DEFAULT 'operator' CHECK(managed_by IN ('operator','app')),
 ADD COLUMN kind text NOT NULL DEFAULT 'json' CHECK(kind IN ('json','discord','telegram','signal')),
 ADD COLUMN version bigint NOT NULL DEFAULT 1,ADD COLUMN relationship_id uuid,ADD COLUMN recipient text NOT NULL DEFAULT '',
 ADD COLUMN sealed_config text,ADD COLUMN archived boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT webhook_relationship_fk FOREIGN KEY(household_id,relationship_id) REFERENCES pactaris.relationships(household_id,id);
ALTER TABLE pactaris.webhook_deliveries ADD COLUMN is_test boolean NOT NULL DEFAULT false;
CREATE TABLE pactaris.webhook_receipts(operation_id uuid PRIMARY KEY,household_id uuid NOT NULL,actor_id uuid NOT NULL,action text NOT NULL,request_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE pactaris.webhook_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pactaris.webhook_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY command_only ON pactaris.webhook_receipts FOR ALL USING(pactaris.command_executor()) WITH CHECK(pactaris.command_executor());

CREATE FUNCTION pactaris.integration_relationship(target uuid,relationship uuid,owner_member uuid,subject_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT CASE WHEN relationship IS NULL THEN owner_member=subject_member ELSE EXISTS(SELECT 1 FROM pactaris.relationships r WHERE r.household_id=target AND r.id=relationship AND r.status='active'
 AND NOT EXISTS(SELECT 1 FROM pactaris.relationship_holds h WHERE h.household_id=r.household_id AND h.relationship_id=r.id AND h.paused)
 AND EXISTS(SELECT 1 FROM pactaris.relationship_participants p WHERE p.household_id=r.household_id AND p.relationship_id=r.id AND p.membership_id=owner_member AND p.decision='accepted')
 AND EXISTS(SELECT 1 FROM pactaris.relationship_participants p WHERE p.household_id=r.household_id AND p.relationship_id=r.id AND p.membership_id=subject_member AND p.decision='accepted')) END
$$;
REVOKE ALL ON FUNCTION pactaris.integration_relationship(uuid,uuid,uuid,uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION pactaris.webhook_sync(instance uuid,configured jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE e jsonb;d pactaris.webhook_destinations;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.webhook.config',0));
 FOR e IN SELECT value FROM jsonb_array_elements(configured) LOOP
  IF NOT EXISTS(SELECT 1 FROM pactaris.households h JOIN pactaris.memberships m ON m.household_id=h.id
   WHERE h.id=(e->>'householdId')::uuid AND h.instance_id=instance AND m.id=(e->>'ownerId')::uuid AND m.status='active') THEN CONTINUE; END IF;
  SELECT * INTO d FROM pactaris.webhook_destinations WHERE household_id=(e->>'householdId')::uuid AND id=(e->>'id')::uuid;
  IF d.id IS NOT NULL AND d.managed_by='app' THEN CONTINUE; END IF;
  IF d.id IS NOT NULL AND (d.fingerprint IS DISTINCT FROM e->>'fingerprint' OR d.owner_id IS DISTINCT FROM (e->>'ownerId')::uuid OR NOT d.enabled) THEN
   DELETE FROM pactaris.webhook_consents WHERE household_id=d.household_id AND destination_id=d.id;
   UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=d.household_id AND destination_id=d.id AND state IN ('pending','sending');
  END IF;
  INSERT INTO pactaris.webhook_destinations(household_id,id,owner_id,name,origin,fingerprint) VALUES((e->>'householdId')::uuid,(e->>'id')::uuid,(e->>'ownerId')::uuid,e->>'name',e->>'origin',e->>'fingerprint')
   ON CONFLICT(household_id,id) DO UPDATE SET owner_id=excluded.owner_id,name=excluded.name,origin=excluded.origin,fingerprint=excluded.fingerprint,enabled=true;
 END LOOP;
 FOR d IN SELECT x.* FROM pactaris.webhook_destinations x JOIN pactaris.households h ON h.id=x.household_id WHERE h.instance_id=instance AND x.enabled AND x.managed_by='operator'
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(configured) cfg WHERE cfg->>'id'=x.id::text AND cfg->>'householdId'=x.household_id::text) LOOP
  UPDATE pactaris.webhook_destinations SET enabled=false WHERE household_id=d.household_id AND id=d.id;
  DELETE FROM pactaris.webhook_consents WHERE household_id=d.household_id AND destination_id=d.id;
  UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=d.household_id AND destination_id=d.id AND state IN ('pending','sending');
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION pactaris.webhook_command(target uuid,instance uuid,actor uuid,body jsonb,change_consent boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;d pactaris.webhook_destinations;dest jsonb;history jsonb;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 IF change_consent THEN
  SELECT * INTO d FROM pactaris.webhook_destinations WHERE household_id=target AND id=(body->>'destinationId')::uuid AND enabled;
  IF d.id IS NULL OR (d.owner_id<>m.id AND (NOT pactaris.authority_area(target,d.owner_id,m.id,'outcomes') OR (d.managed_by='app' AND NOT pactaris.integration_relationship(target,d.relationship_id,d.owner_id,m.id)))) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  IF body->'allowed'='true'::jsonb THEN
   INSERT INTO pactaris.webhook_consents(household_id,destination_id,subject_id,fingerprint) VALUES(target,d.id,m.id,d.fingerprint) ON CONFLICT(household_id,destination_id,subject_id) DO UPDATE SET fingerprint=excluded.fingerprint,allowed_since=statement_timestamp();
  ELSE
   DELETE FROM pactaris.webhook_consents WHERE household_id=target AND destination_id=d.id AND subject_id=m.id;
   UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=target AND destination_id=d.id AND m.id IN (owner_id,subject_id) AND state IN ('pending','sending');
  END IF;
  INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters) VALUES(target,gen_random_uuid(),actor,'workspace.webhookConsent',d.id,jsonb_build_object('allowed',body->'allowed'));
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'origin',x.origin,'ownerId',x.owner_id,'mine',x.owner_id=m.id,'kind',x.kind,'version',x.version::text,'managedBy',x.managed_by,'enabled',x.enabled,'relationshipId',x.relationship_id,'recipient',x.recipient,'consented',EXISTS(SELECT 1 FROM pactaris.webhook_consents c WHERE c.household_id=target AND c.destination_id=x.id AND c.subject_id=m.id AND c.fingerprint=x.fingerprint)) ORDER BY x.name),'[]') INTO dest
 FROM pactaris.webhook_destinations x WHERE x.household_id=target AND NOT x.archived AND (x.owner_id=m.id OR (x.enabled AND pactaris.authority_area(target,x.owner_id,m.id,'outcomes') AND (x.managed_by='operator' OR pactaris.integration_relationship(target,x.relationship_id,x.owner_id,m.id))));
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'destinationId',x.destination_id,'ruleId',x.rule_id,'state',x.state,'attempts',x.attempts,'httpStatus',x.http_status,'createdAt',x.created_at,'isTest',x.is_test) ORDER BY x.created_at DESC),'[]') INTO history
 FROM (SELECT * FROM pactaris.webhook_deliveries WHERE household_id=target AND m.id IN (owner_id,subject_id) ORDER BY created_at DESC LIMIT 50) x;
 RETURN jsonb_build_object('householdId',target,'operationId',body->>'operationId','actorMembershipId',m.id,'status',CASE WHEN change_consent THEN 'applied' ELSE 'listed' END,'webhooks',jsonb_build_object('destinations',dest,'deliveries',history,'relationships',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'name',r.label) ORDER BY r.label),'[]'::jsonb) FROM pactaris.relationships r WHERE r.household_id=target AND pactaris.integration_relationship(target,r.id,m.id,m.id))));
END $$;

ALTER FUNCTION pactaris.webhook_allowed(pactaris.automation_rules) RENAME TO webhook_allowed_before_destinations;
CREATE FUNCTION pactaris.webhook_allowed(r pactaris.automation_rules) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
 SELECT pactaris.webhook_allowed_before_destinations(r) AND EXISTS(SELECT 1 FROM pactaris.webhook_destinations d WHERE d.household_id=r.household_id AND d.id=r.webhook_id AND NOT d.archived
 AND (d.managed_by='operator' OR (d.sealed_config IS NOT NULL AND pactaris.integration_relationship(r.household_id,d.relationship_id,r.owner_id,r.subject_id))))
$$;
REVOKE ALL ON FUNCTION pactaris.webhook_allowed(pactaris.automation_rules) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.webhook_allowed_before_destinations(pactaris.automation_rules) FROM PUBLIC;
CREATE FUNCTION pactaris.integration_rule_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 IF NEW.action_kind='webhook' AND EXISTS(SELECT 1 FROM pactaris.webhook_destinations d WHERE d.household_id=NEW.household_id AND d.id=NEW.webhook_id AND d.managed_by='app' AND (d.archived OR NOT pactaris.integration_relationship(NEW.household_id,d.relationship_id,NEW.owner_id,NEW.subject_id))) THEN
 RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pactaris.integration_rule_scope() FROM PUBLIC;
CREATE TRIGGER integration_rule_scope BEFORE INSERT OR UPDATE OF action_kind,webhook_id,subject_id ON pactaris.automation_rules FOR EACH ROW EXECUTE FUNCTION pactaris.integration_rule_scope();

CREATE FUNCTION pactaris.webhook_manage(target uuid,instance uuid,actor uuid,command_action text,body jsonb,prepared jsonb,command_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE m pactaris.memberships;d pactaris.webhook_destinations;receipt pactaris.webhook_receipts;dest uuid;rel uuid;next_version bigint;
BEGIN
 m=pactaris.automation_member(target,instance,actor,body);
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.webhook.operation.'||(body->>'operationId'),0));
 PERFORM pg_advisory_xact_lock(hashtextextended('pactaris.household.'||target::text,0));
 SELECT * INTO receipt FROM pactaris.webhook_receipts WHERE operation_id=(body->>'operationId')::uuid;
 IF receipt.operation_id IS NOT NULL THEN
  IF receipt.household_id<>target OR receipt.actor_id<>m.id OR receipt.action<>command_action OR receipt.request_hash<>command_hash THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
  RETURN pactaris.webhook_command(target,instance,actor,body,false); END IF;
 IF (m.safety_paused OR EXISTS(SELECT 1 FROM pactaris.households WHERE id=target AND status<>'active')) AND NOT (command_action='webhookState' AND body->>'state' IN ('disabled','deleted')) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.paused'; END IF;
 dest=coalesce((body->>'destinationId')::uuid,(body->>'operationId')::uuid);
 SELECT * INTO d FROM pactaris.webhook_destinations WHERE household_id=target AND id=dest FOR UPDATE;
 IF body->>'destinationId' IS NOT NULL AND (d.id IS NULL OR d.owner_id<>m.id OR d.managed_by<>'app' OR d.archived) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
 IF d.id IS NOT NULL AND (d.owner_id<>m.id OR d.managed_by<>'app' OR d.version::text IS DISTINCT FROM body->>'version') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.conflict'; END IF;
 IF command_action='webhookSave' THEN
  rel=(body->>'relationshipId')::uuid;
  IF NOT pactaris.integration_relationship(target,rel,m.id,m.id) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  IF d.id IS NULL AND ((SELECT count(*) FROM pactaris.webhook_destinations WHERE household_id=target AND owner_id=m.id AND NOT archived)>=20 OR (SELECT count(*) FROM pactaris.webhook_destinations WHERE household_id=target AND NOT archived)>=100) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.capacity'; END IF;
  IF body->'config'='null'::jsonb THEN
   IF d.sealed_config IS NULL OR body->>'type'<>d.kind THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
   prepared=jsonb_build_object('origin',d.origin,'recipient',d.recipient,'sealedConfig',d.sealed_config,'fingerprint',encode(sha256(convert_to(d.fingerprint||(body->>'name')||coalesce(rel::text,''),'UTF8')),'hex'));
  END IF;
  IF coalesce(length(prepared->>'sealedConfig'),0) NOT BETWEEN 20 AND 12000 OR prepared->>'fingerprint' !~ '^[a-f0-9]{64}$' OR char_length(body->>'name') NOT BETWEEN 1 AND 80 OR body->>'type' NOT IN ('json','discord','signal','telegram') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
  INSERT INTO pactaris.webhook_destinations(household_id,id,owner_id,name,origin,fingerprint,managed_by,kind,relationship_id,recipient,sealed_config)
   VALUES(target,dest,m.id,body->>'name',prepared->>'origin',prepared->>'fingerprint','app',body->>'type',rel,prepared->>'recipient',prepared->>'sealedConfig')
   ON CONFLICT(household_id,id) DO UPDATE SET name=excluded.name,origin=excluded.origin,fingerprint=excluded.fingerprint,kind=excluded.kind,relationship_id=excluded.relationship_id,recipient=excluded.recipient,sealed_config=excluded.sealed_config,version=pactaris.webhook_destinations.version+1;
 ELSIF command_action='webhookState' THEN
  IF d.id IS NULL OR body->>'state' NOT IN ('enabled','disabled','deleted') THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
  UPDATE pactaris.webhook_destinations SET enabled=(body->>'state'='enabled'),archived=(body->>'state'='deleted'),sealed_config=CASE WHEN body->>'state'='deleted' THEN NULL ELSE sealed_config END,version=version+1 WHERE household_id=target AND id=dest;
 ELSIF command_action='webhookTest' THEN
  IF d.id IS NULL OR NOT d.enabled OR NOT pactaris.integration_relationship(target,d.relationship_id,m.id,m.id) THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.denied'; END IF;
  IF (SELECT count(*) FROM pactaris.webhook_receipts WHERE household_id=target AND actor_id=m.id AND action='webhookTest' AND created_at>now()-interval '1 hour')>=10 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.capacity'; END IF;
  INSERT INTO pactaris.webhook_deliveries(household_id,id,destination_id,rule_id,rule_version,owner_id,subject_id,fingerprint,event_at,payload,is_test)
   VALUES(target,(body->>'operationId')::uuid,dest,dest,d.version,m.id,m.id,d.fingerprint,now(),prepared->'testPayload',true);
 ELSE RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid'; END IF;
 IF command_action<>'webhookTest' THEN
  DELETE FROM pactaris.webhook_consents WHERE household_id=target AND destination_id=dest;
  UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=target AND destination_id=dest AND state IN ('pending','sending');
 END IF;
 INSERT INTO pactaris.webhook_receipts VALUES((body->>'operationId')::uuid,target,m.id,command_action,command_hash,now());
 INSERT INTO pactaris.audit_events(household_id,id,actor_account_id,event_key,resource_id,parameters) VALUES(target,gen_random_uuid(),actor,'workspace.'||command_action,dest,'{}');
 RETURN pactaris.webhook_command(target,instance,actor,body,false);
END $$;
REVOKE ALL ON FUNCTION pactaris.webhook_manage(uuid,uuid,uuid,text,jsonb,jsonb,text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION pactaris.webhook_claim(instance uuid,token uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE d pactaris.webhook_deliveries;r pactaris.automation_rules;
BEGIN
 DELETE FROM pactaris.webhook_receipts x WHERE x.created_at<now()-interval '30 days' AND EXISTS(SELECT 1 FROM pactaris.households h WHERE h.id=x.household_id AND h.instance_id=instance);
 UPDATE pactaris.automation_events e SET webhook_context=NULL WHERE e.webhook_context IS NOT NULL AND e.occurred_at<now()-interval '7 days' AND EXISTS(SELECT 1 FROM pactaris.households h WHERE h.id=e.household_id AND h.instance_id=instance);
 UPDATE pactaris.webhook_deliveries SET payload=NULL WHERE payload IS NOT NULL AND state IN ('delivered','failed','cancelled') AND created_at<now()-interval '7 days' AND EXISTS(SELECT 1 FROM pactaris.households h WHERE h.id=household_id AND h.instance_id=instance);
 DELETE FROM pactaris.webhook_deliveries old_delivery WHERE old_delivery.created_at<now()-interval '30 days' AND EXISTS(SELECT 1 FROM pactaris.households h WHERE h.id=old_delivery.household_id AND h.instance_id=instance);
 FOR d IN SELECT x.* FROM pactaris.webhook_deliveries x JOIN pactaris.households h ON h.id=x.household_id WHERE h.instance_id=instance
  AND x.state IN ('pending','sending') AND x.next_attempt<=now() ORDER BY x.next_attempt LIMIT 20 FOR UPDATE OF x SKIP LOCKED LOOP
  IF d.is_test THEN
   IF NOT EXISTS(SELECT 1 FROM pactaris.webhook_destinations x JOIN pactaris.memberships m ON m.household_id=x.household_id AND m.id=x.owner_id JOIN pactaris.households h ON h.id=x.household_id
    WHERE x.household_id=d.household_id AND x.id=d.destination_id AND x.enabled AND NOT x.archived AND x.version=d.rule_version AND x.fingerprint=d.fingerprint AND m.status='active' AND NOT m.safety_paused AND h.status='active' AND pactaris.integration_relationship(x.household_id,x.relationship_id,x.owner_id,x.owner_id))
    OR d.created_at<now()-interval '1 day' OR d.attempts>=5 THEN
    UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=d.household_id AND id=d.id;CONTINUE; END IF;
  ELSE
  SELECT * INTO r FROM pactaris.automation_rules WHERE household_id=d.household_id AND id=d.rule_id;
  IF r.id IS NULL OR r.version<>d.rule_version OR NOT pactaris.webhook_allowed(r)
   OR NOT EXISTS(SELECT 1 FROM pactaris.webhook_destinations WHERE household_id=d.household_id AND id=d.destination_id AND fingerprint=d.fingerprint AND enabled)
   OR (d.payload->'source'->'resource'->>'kind'='assignedTask' AND NOT EXISTS(SELECT 1 FROM pactaris.partner_tasks t WHERE t.household_id=d.household_id AND t.id=(d.payload->'source'->'resource'->>'id')::uuid AND t.state NOT IN ('cancelled','declined')))
   OR (d.payload->'source'->'resource'->>'kind'='personalTask' AND NOT EXISTS(SELECT 1 FROM pactaris.tasks t WHERE t.household_id=d.household_id AND t.id=(d.payload->'source'->'resource'->>'id')::uuid AND t.state<>'archived'))
   OR (d.payload->'source'->'resource'->>'kind'='assignedHabit' AND NOT EXISTS(SELECT 1 FROM pactaris.authority_habits a WHERE a.household_id=d.household_id AND a.id=(d.payload->'source'->'resource'->>'id')::uuid AND a.state='active' AND NOT a.plan_frozen))
   OR d.created_at<now()-interval '1 day' OR d.attempts>=5 THEN
   UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=d.household_id AND id=d.id;CONTINUE;
  END IF;
  END IF;
  UPDATE pactaris.webhook_deliveries SET state='sending',attempts=attempts+1,lease=token,next_attempt=now()+interval '2 minutes' WHERE household_id=d.household_id AND id=d.id;
  RETURN jsonb_build_object('id',d.id,'destinationId',d.destination_id,'fingerprint',d.fingerprint,'payload',d.payload,'householdId',d.household_id,'ownerId',d.owner_id,'sealedConfig',(SELECT sealed_config FROM pactaris.webhook_destinations WHERE household_id=d.household_id AND id=d.destination_id));
 END LOOP;
 RETURN NULL;
END $$;

CREATE FUNCTION pactaris.integration_relationship_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 DELETE FROM pactaris.webhook_consents c USING pactaris.webhook_destinations d WHERE d.household_id=c.household_id AND d.id=c.destination_id AND d.household_id=NEW.household_id AND d.relationship_id=NEW.id;
 UPDATE pactaris.webhook_deliveries x SET state='cancelled',payload=NULL WHERE x.household_id=NEW.household_id AND x.state IN ('pending','sending') AND EXISTS(SELECT 1 FROM pactaris.webhook_destinations d WHERE d.household_id=x.household_id AND d.id=x.destination_id AND d.relationship_id=NEW.id);
 UPDATE pactaris.automation_events e SET webhook_context=NULL WHERE e.household_id=NEW.household_id AND EXISTS(SELECT 1 FROM pactaris.relationship_participants p WHERE p.household_id=e.household_id AND p.relationship_id=NEW.id AND p.membership_id=e.subject_id);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.integration_relationship_fence() FROM PUBLIC;
CREATE TRIGGER integration_relationship_fence AFTER UPDATE OF status ON pactaris.relationships FOR EACH ROW WHEN(OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION pactaris.integration_relationship_fence();
CREATE FUNCTION pactaris.integration_owner_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 UPDATE pactaris.webhook_destinations SET enabled=false,archived=true,sealed_config=NULL,name=id::text,recipient='' WHERE household_id=NEW.household_id AND owner_id=NEW.id AND managed_by='app';RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.integration_owner_fence() FROM PUBLIC;
CREATE TRIGGER integration_owner_fence AFTER UPDATE OF status ON pactaris.memberships FOR EACH ROW WHEN(OLD.status IS DISTINCT FROM NEW.status AND NEW.status<>'active') EXECUTE FUNCTION pactaris.integration_owner_fence();

CREATE FUNCTION pactaris.integration_hold_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 IF NOT NEW.paused THEN RETURN NULL; END IF;
 UPDATE pactaris.webhook_deliveries x SET state='cancelled',payload=NULL WHERE x.household_id=NEW.household_id AND x.state IN ('pending','sending') AND EXISTS(SELECT 1 FROM pactaris.webhook_destinations d WHERE d.household_id=x.household_id AND d.id=x.destination_id AND d.relationship_id=NEW.relationship_id);
 UPDATE pactaris.automation_events e SET webhook_context=NULL WHERE e.household_id=NEW.household_id AND EXISTS(SELECT 1 FROM pactaris.relationship_participants p WHERE p.household_id=e.household_id AND p.relationship_id=NEW.relationship_id AND p.membership_id=e.subject_id);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.integration_hold_fence() FROM PUBLIC;
CREATE TRIGGER integration_hold_fence AFTER INSERT OR UPDATE OF paused ON pactaris.relationship_holds FOR EACH ROW EXECUTE FUNCTION pactaris.integration_hold_fence();
CREATE FUNCTION pactaris.integration_limit_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
BEGIN
 IF NOT(coalesce(NEW.limits->'blockedActivities','[]'::jsonb)?'task') THEN RETURN NULL; END IF;
 UPDATE pactaris.webhook_deliveries SET state='cancelled',payload=NULL WHERE household_id=NEW.household_id AND NEW.membership_id IN(owner_id,subject_id) AND state IN('pending','sending');
 UPDATE pactaris.automation_events SET webhook_context=NULL WHERE household_id=NEW.household_id AND (subject_id=NEW.membership_id OR webhook_context->'creator'->>'membershipId'=NEW.membership_id::text);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pactaris.integration_limit_fence() FROM PUBLIC;
CREATE TRIGGER integration_limit_fence AFTER INSERT OR UPDATE OF limits ON pactaris.personal_limits FOR EACH ROW EXECUTE FUNCTION pactaris.integration_limit_fence();

ALTER FUNCTION pactaris.account_export_page(uuid,uuid,text,text,integer) RENAME TO account_export_page_before_integrations;
CREATE FUNCTION pactaris.account_export_page(instance uuid,account uuid,section text,after text,max_rows integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE members uuid[];rows jsonb;last text;
BEGIN
 IF section IS DISTINCT FROM 'integrationDestinations' THEN RETURN pactaris.account_export_page_before_integrations(instance,account,section,after,max_rows); END IF;
 IF instance IS NULL OR account IS NULL OR max_rows NOT BETWEEN 1 AND 25 OR coalesce(length(after),0)>200 THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='account.invalid'; END IF;
 SELECT coalesce(array_agg(m.id),'{}') INTO members FROM pactaris.memberships m JOIN pactaris.households h ON h.id=m.household_id WHERE h.instance_id=instance AND m.account_id=account;
 SELECT jsonb_agg(x.row ORDER BY x.k),max(x.k) INTO rows,last FROM (
  SELECT d.household_id::text||':'||d.id::text k,jsonb_build_object('householdId',d.household_id,'destinationId',d.id,'name',d.name,'kind',d.kind,'version',d.version::text,'origin',d.origin,'recipient',d.recipient,'relationshipId',d.relationship_id,'enabled',d.enabled,'archived',d.archived,
   'ownSharingApproval',EXISTS(SELECT 1 FROM pactaris.webhook_consents c WHERE c.household_id=d.household_id AND c.destination_id=d.id AND c.subject_id=ANY(members) AND c.fingerprint=d.fingerprint)) row
  FROM pactaris.webhook_destinations d WHERE d.owner_id=ANY(members) AND d.household_id::text||':'||d.id::text>coalesce(after,'') ORDER BY 1 LIMIT max_rows) x;
 rows=coalesce(rows,'[]'::jsonb);
 RETURN jsonb_build_object('section',section,'records',rows,'next',CASE WHEN jsonb_array_length(rows)=max_rows THEN last END);
END $$;
REVOKE ALL ON FUNCTION pactaris.account_export_page(uuid,uuid,text,text,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.account_export_page_before_integrations(uuid,uuid,text,text,integer) FROM PUBLIC;
