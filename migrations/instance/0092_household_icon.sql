-- A dynamic's icon: one of the curated symbols with one of the curated colours (owner decision, 3 December
-- 2026). Owners and administrators set it with the dynamic's other settings (settingsUpdate), so the same
-- role check, optimistic version and audit apply. The names are checked against the curated lists in
-- packages/auth/household-icon.ts before they reach this function; the database only enforces their shape,
-- so a later release can add symbols without a migration. Nothing is copied: workspace_command is wrapped.
ALTER TABLE pactaris.households
 ADD COLUMN icon text CHECK (icon ~ '^[a-z][a-z0-9-]{1,30}$'),
 ADD COLUMN icon_color text CHECK (icon_color ~ '^[a-z]{3,12}$'),
 ADD CONSTRAINT households_icon_pair CHECK ((icon IS NULL) = (icon_color IS NULL));

ALTER FUNCTION pactaris.workspace_command(uuid,uuid,uuid,uuid,text,jsonb,text) RENAME TO workspace_command_before_icon;
CREATE FUNCTION pactaris.workspace_command(target uuid,instance uuid,actor uuid,operation uuid,action text,body jsonb,fingerprint text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pactaris,pg_temp AS $$
DECLARE result jsonb;chosen text;colour text;
BEGIN
 IF action='settingsUpdate' AND (body ? 'icon' OR body ? 'iconColor') THEN
  chosen=body->>'icon';colour=body->>'iconColor';
  IF NOT (body ? 'icon' AND body ? 'iconColor') OR (chosen IS NULL)<>(colour IS NULL)
   OR (chosen IS NOT NULL AND (chosen!~'^[a-z][a-z0-9-]{1,30}$' OR colour!~'^[a-z]{3,12}$')) THEN
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='workspace.invalid';
  END IF;
  -- The earlier layer checks the role, the version and the name, and records the change.
  result=pactaris.workspace_command_before_icon(target,instance,actor,operation,action,body-'icon'-'iconColor',fingerprint);
  UPDATE pactaris.households SET icon=chosen,icon_color=colour WHERE id=target;
  RETURN result;
 END IF;
 result=pactaris.workspace_command_before_icon(target,instance,actor,operation,action,body,fingerprint);
 IF action='workspaceRead' AND jsonb_typeof(result->'household')='object' THEN
  SELECT h.icon,h.icon_color INTO chosen,colour FROM pactaris.households h WHERE h.id=target;
  result=jsonb_set(result,'{household}',(result->'household')||jsonb_build_object('icon',chosen,'iconColor',colour));
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION pactaris.workspace_command(uuid,uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pactaris.workspace_command_before_icon(uuid,uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC;
