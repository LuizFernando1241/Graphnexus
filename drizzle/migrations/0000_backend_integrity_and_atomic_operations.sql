-- Additive guards: existing entities, references, and archived legacy data are untouched.
CREATE INDEX IF NOT EXISTS notes_owner_idx ON public.notes(user_id);
CREATE INDEX IF NOT EXISTS tasks_owner_idx ON public.tasks(user_id);
CREATE INDEX IF NOT EXISTS projects_owner_idx ON public.projects(user_id);
CREATE INDEX IF NOT EXISTS entity_links_owner_idx ON public.entity_links(user_id);
CREATE INDEX IF NOT EXISTS radar_entity_links_owner_idx ON public.radar_entity_links(user_id);
CREATE INDEX IF NOT EXISTS radar_historico_owner_idx ON public.radar_historico(user_id);

CREATE OR REPLACE FUNCTION public.owns_active_entity(p_type text, p_id uuid, p_owner uuid, p_include_archived boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public AS $$
 SELECT CASE p_type
 WHEN 'note' THEN EXISTS(SELECT 1 FROM public.notes WHERE id=p_id AND user_id=p_owner AND (p_include_archived OR NOT archived))
 WHEN 'task' THEN EXISTS(SELECT 1 FROM public.tasks WHERE id=p_id AND user_id=p_owner AND (p_include_archived OR NOT archived))
 WHEN 'project' THEN EXISTS(SELECT 1 FROM public.projects WHERE id=p_id AND user_id=p_owner AND (p_include_archived OR NOT archived))
 ELSE false END;
$$;
REVOKE ALL ON FUNCTION public.owns_active_entity(text,uuid,uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owns_active_entity(text,uuid,uuid,boolean) TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.validate_entity_reference()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
BEGIN
 IF TG_TABLE_NAME='entity_embeddings' THEN
   IF NOT public.owns_active_entity(NEW.entity_type,NEW.entity_id,NEW.user_id,true) THEN RAISE EXCEPTION 'Entity not found or not owned'; END IF;
 ELSE
   -- Status-only changes to historical suggestions remain compatible.
   IF TG_OP='UPDATE' THEN
     IF (NEW.source_type,NEW.source_id,NEW.target_type,NEW.target_id,NEW.user_id) IS NOT DISTINCT FROM (OLD.source_type,OLD.source_id,OLD.target_type,OLD.target_id,OLD.user_id) THEN RETURN NEW; END IF;
   END IF;
   IF NOT public.owns_active_entity(NEW.source_type,NEW.source_id,NEW.user_id,true)
      OR NOT public.owns_active_entity(NEW.target_type,NEW.target_id,NEW.user_id,true) THEN RAISE EXCEPTION 'Invalid or unowned link endpoint'; END IF;
   IF NEW.source_type=NEW.target_type AND NEW.source_id=NEW.target_id THEN RAISE EXCEPTION 'Cannot link an entity to itself'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER validate_links_before_write BEFORE INSERT OR UPDATE ON public.entity_links FOR EACH ROW EXECUTE FUNCTION public.validate_entity_reference();
CREATE TRIGGER validate_suggestions_before_write BEFORE INSERT OR UPDATE ON public.link_suggestions FOR EACH ROW EXECUTE FUNCTION public.validate_entity_reference();
CREATE TRIGGER validate_embeddings_before_write BEFORE INSERT OR UPDATE ON public.entity_embeddings FOR EACH ROW EXECUTE FUNCTION public.validate_entity_reference();

CREATE OR REPLACE FUNCTION public.validate_project_parent()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE v_parent uuid; v_seen uuid[]:=ARRAY[NEW.id];
BEGIN
 IF TG_OP='UPDATE' THEN
   IF NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id AND NEW.user_id=OLD.user_id THEN RETURN NEW; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text,0));
 v_parent:=NEW.parent_id;
 WHILE v_parent IS NOT NULL LOOP
   IF v_parent=ANY(v_seen) THEN RAISE EXCEPTION 'Project hierarchy would contain a cycle'; END IF;
   v_seen:=array_append(v_seen,v_parent);
   SELECT parent_id INTO v_parent FROM public.projects WHERE id=v_parent AND user_id=NEW.user_id;
   IF NOT FOUND THEN RAISE EXCEPTION 'Parent project not found or not owned'; END IF;
 END LOOP;
 RETURN NEW;
END;
$$;
CREATE TRIGGER validate_project_parent_before_write BEFORE INSERT OR UPDATE OF parent_id,user_id ON public.projects FOR EACH ROW EXECUTE FUNCTION public.validate_project_parent();

CREATE OR REPLACE FUNCTION public.auto_triage_tasks()
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path=public AS $$
 UPDATE public.tasks SET status='todo'
 WHERE user_id=(select auth.uid()) AND NOT archived AND status='backlog'
 AND due_date IS NOT NULL AND due_date<=CURRENT_DATE+2
 AND (manual_status_override IS NULL OR manual_status_override<now()-interval '24 hours');
$$;
REVOKE ALL ON FUNCTION public.auto_triage_tasks() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.auto_triage_tasks() TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.match_entities(query_embedding extensions.vector,match_count integer DEFAULT 10,exclude_type text DEFAULT NULL,exclude_id uuid DEFAULT NULL)
RETURNS TABLE(entity_type text,entity_id uuid,content_preview text,similarity double precision)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public,extensions AS $$
 SELECT e.entity_type,e.entity_id,e.content_preview,1-(e.embedding<=>query_embedding)
 FROM public.entity_embeddings e WHERE e.user_id=(select auth.uid())
 AND public.owns_active_entity(e.entity_type,e.entity_id,e.user_id)
 AND (exclude_type IS NULL OR exclude_id IS NULL OR NOT(e.entity_type=exclude_type AND e.entity_id=exclude_id))
 ORDER BY e.embedding<=>query_embedding LIMIT greatest(1,least(coalesce(match_count,10),30));
$$;
REVOKE ALL ON FUNCTION public.match_entities(extensions.vector,integer,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.match_entities(extensions.vector,integer,text,uuid) TO authenticated,service_role;

-- Only explicit future deletion requests use this operation; no cleanup runs in this migration.
CREATE OR REPLACE FUNCTION public.delete_owned_entity(p_type text,p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE v_owner uuid:=auth.uid();
BEGIN
 IF v_owner IS NULL OR NOT public.owns_active_entity(p_type,p_id,v_owner,true) THEN RAISE EXCEPTION 'Entity not found or not owned'; END IF;
 CASE p_type
 WHEN 'note' THEN DELETE FROM public.notes WHERE id=p_id AND user_id=v_owner;
 WHEN 'task' THEN DELETE FROM public.tasks WHERE id=p_id AND user_id=v_owner;
 WHEN 'project' THEN DELETE FROM public.projects WHERE id=p_id AND user_id=v_owner;
 ELSE RAISE EXCEPTION 'Invalid entity type'; END CASE;
 DELETE FROM public.entity_links WHERE user_id=v_owner AND ((source_type=p_type AND source_id=p_id) OR (target_type=p_type AND target_id=p_id));
 DELETE FROM public.link_suggestions WHERE user_id=v_owner AND ((source_type=p_type AND source_id=p_id) OR (target_type=p_type AND target_id=p_id));
 DELETE FROM public.entity_embeddings WHERE user_id=v_owner AND entity_type=p_type AND entity_id=p_id;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_owned_entity(text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.delete_owned_entity(text,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.accept_link_suggestion(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE s public.link_suggestions; v_owner uuid:=auth.uid();
BEGIN
 SELECT * INTO s FROM public.link_suggestions WHERE id=p_id AND user_id=v_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Suggestion not found'; END IF;
 IF s.status='accepted' THEN RETURN; END IF;
 IF s.status<>'pending' THEN RAISE EXCEPTION 'Suggestion is not pending'; END IF;
 IF NOT public.owns_active_entity(s.source_type,s.source_id,v_owner) OR NOT public.owns_active_entity(s.target_type,s.target_id,v_owner) THEN RAISE EXCEPTION 'Suggestion endpoint is unavailable'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_owner::text||least(s.source_type||s.source_id,s.target_type||s.target_id)||greatest(s.source_type||s.source_id,s.target_type||s.target_id),0));
 IF NOT EXISTS(SELECT 1 FROM public.entity_links l WHERE l.user_id=v_owner AND ((l.source_type=s.source_type AND l.source_id=s.source_id AND l.target_type=s.target_type AND l.target_id=s.target_id) OR (l.target_type=s.source_type AND l.target_id=s.source_id AND l.source_type=s.target_type AND l.source_id=s.target_id))) THEN
 INSERT INTO public.entity_links(user_id,source_type,source_id,target_type,target_id,label) VALUES(v_owner,s.source_type,s.source_id,s.target_type,s.target_id,'Sugerido por IA');
 END IF;
 UPDATE public.link_suggestions SET status='accepted' WHERE id=s.id;
END;
$$;
REVOKE ALL ON FUNCTION public.accept_link_suggestion(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.accept_link_suggestion(uuid) TO authenticated;

ALTER TABLE public.tasks ADD COLUMN recurrence_source_id uuid;
CREATE UNIQUE INDEX tasks_recurrence_source_unique ON public.tasks(recurrence_source_id) WHERE recurrence_source_id IS NOT NULL;
COMMENT ON COLUMN public.tasks.recurrence_source_id IS 'Source occurrence for idempotent atomic completion; historical tasks are unchanged.';
CREATE OR REPLACE FUNCTION public.next_recurrence_date(p_base date,p_rule text,p_days integer[],p_today date DEFAULT CURRENT_DATE)
RETURNS date LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE v_parts text[]; v_interval integer; v_base date:=greatest(coalesce(p_base,p_today),p_today); v_candidate date; i integer; v_month date;
BEGIN
 IF p_rule IS NULL OR p_rule!~'^every:[1-9][0-9]*:(day|week|month|custom_days)$' THEN RAISE EXCEPTION 'Invalid recurrence rule'; END IF;
 v_parts:=string_to_array(p_rule,':'); v_interval:=v_parts[2]::integer;
 IF v_interval>365 THEN RAISE EXCEPTION 'Recurrence interval too large'; END IF;
 CASE v_parts[3]
 WHEN 'day' THEN RETURN v_base+v_interval;
 WHEN 'week' THEN RETURN v_base+7*v_interval;
 WHEN 'month' THEN RETURN (v_base+make_interval(months=>v_interval))::date;
 WHEN 'custom_days' THEN
   IF p_days IS NULL OR cardinality(p_days)=0 OR EXISTS(SELECT 1 FROM unnest(p_days) d WHERE d NOT BETWEEN 0 AND 6 OR d IS NULL) THEN RAISE EXCEPTION 'Invalid recurrence days'; END IF;
   FOR i IN 1..(7*v_interval+7) LOOP
     v_candidate:=v_base+i;
     IF extract(dow FROM v_candidate)::integer=ANY(p_days) AND ((v_candidate-date_trunc('week',v_base)::date)/7)%v_interval=0 THEN RETURN v_candidate; END IF;
   END LOOP;
 END CASE;
 RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.next_recurrence_date(date,text,integer[],date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.next_recurrence_date(date,text,integer[],date) TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.complete_recurring_task(p_id uuid,p_today date DEFAULT CURRENT_DATE)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE t public.tasks; v_next date; v_id uuid; v_owner uuid:=auth.uid();
BEGIN
 SELECT * INTO t FROM public.tasks WHERE id=p_id AND user_id=v_owner FOR UPDATE;
 IF NOT FOUND OR t.archived THEN RAISE EXCEPTION 'Task unavailable'; END IF;
 IF t.status='done' THEN SELECT id INTO v_id FROM public.tasks WHERE recurrence_source_id=t.id AND user_id=v_owner; RETURN v_id; END IF;
 IF t.recurrence_rule IS NOT NULL THEN v_next:=public.next_recurrence_date(t.due_date,t.recurrence_rule,t.recurrence_days,p_today); END IF;
 UPDATE public.tasks SET status='done',completed_at=now() WHERE id=t.id;
 IF v_next IS NULL OR (t.recurrence_end_date IS NOT NULL AND v_next>t.recurrence_end_date) THEN RETURN NULL; END IF;
 SELECT id INTO v_id FROM public.tasks WHERE recurrence_source_id=t.id AND user_id=v_owner;
 IF v_id IS NOT NULL THEN RETURN v_id; END IF;
 INSERT INTO public.tasks(user_id,title,description,status,priority,due_date,due_time,estimated_minutes,subtasks,recurrence_rule,recurrence_end_date,recurrence_parent_id,recurrence_days,recurrence_source_id)
 VALUES(v_owner,t.title,t.description,CASE WHEN v_next<=p_today THEN 'todo' ELSE 'backlog' END,t.priority,v_next,t.due_time,t.estimated_minutes,
 coalesce((SELECT jsonb_agg(s||jsonb_build_object('done',false,'completed',false)) FROM jsonb_array_elements(t.subtasks) s),'[]'::jsonb),t.recurrence_rule,t.recurrence_end_date,coalesce(t.recurrence_parent_id,t.id),t.recurrence_days,t.id) RETURNING id INTO v_id;
 INSERT INTO public.entity_links(user_id,source_type,source_id,target_type,target_id,label)
 SELECT v_owner,l.source_type,CASE WHEN l.source_type='task' AND l.source_id=t.id THEN v_id ELSE l.source_id END,l.target_type,CASE WHEN l.target_type='task' AND l.target_id=t.id THEN v_id ELSE l.target_id END,l.label
 FROM public.entity_links l WHERE l.user_id=v_owner AND ((l.source_type='task' AND l.source_id=t.id) OR (l.target_type='task' AND l.target_id=t.id))
 AND public.owns_active_entity(l.source_type,l.source_id,v_owner,true) AND public.owns_active_entity(l.target_type,l.target_id,v_owner,true);
 RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_recurring_task(uuid,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.complete_recurring_task(uuid,date) TO authenticated;

-- Optimize existing owner policies without changing access rules.
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT tablename,policyname FROM pg_policies WHERE schemaname='public' AND cmd='ALL' AND qual='(auth.uid() = user_id)' AND with_check='(auth.uid() = user_id)' LOOP
 EXECUTE format('ALTER POLICY %I ON public.%I USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id)',p.policyname,p.tablename);
 END LOOP;
END $$;
