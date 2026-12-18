CREATE TABLE public.capture_requests(user_id uuid NOT NULL, request_id uuid NOT NULL, result jsonb NOT NULL, PRIMARY KEY(user_id,request_id));
GRANT SELECT,INSERT ON public.capture_requests TO authenticated;
GRANT ALL ON public.capture_requests TO service_role;
ALTER TABLE public.capture_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY capture_requests_own ON public.capture_requests FOR ALL TO authenticated USING(user_id=(select auth.uid())) WITH CHECK(user_id=(select auth.uid()));
CREATE OR REPLACE FUNCTION public.create_capture_batch(p_request_id uuid,p_drafts jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE v_owner uuid:=auth.uid(); d jsonb; ti jsonb; v_id uuid; v_task uuid; v_ids uuid[]:='{}'; v_kinds text[]:='{}'; v_result jsonb:='[]'; v_idx integer; v_title text; v_desc text;
BEGIN
 IF v_owner IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
 IF jsonb_typeof(p_drafts)<>'array' OR jsonb_array_length(p_drafts) NOT BETWEEN 1 AND 12 THEN RAISE EXCEPTION 'Invalid drafts'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_owner::text||p_request_id::text,0));
 SELECT result INTO v_result FROM public.capture_requests WHERE user_id=v_owner AND request_id=p_request_id;
 IF FOUND THEN RETURN v_result; END IF;
 v_result:='[]';
 FOR d IN SELECT value FROM jsonb_array_elements(p_drafts) LOOP
   v_title:=trim(d->>'title');
   IF v_title IS NULL OR length(v_title) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Invalid title'; END IF;
   v_desc:=coalesce(nullif(trim(d->>'description'),''),nullif(trim(d->>'content'),''));
   IF d->>'kind'='task' THEN
     IF jsonb_typeof(d->'tags')='array' AND jsonb_array_length(d->'tags')>0 THEN
       v_desc:=concat_ws(E'\n\n',v_desc,(SELECT string_agg('#'||value,' ') FROM jsonb_array_elements_text(d->'tags')));
     END IF;
     INSERT INTO public.tasks(user_id,title,description,status,priority,due_date,due_time,recurrence_rule,recurrence_days,subtasks)
     VALUES(v_owner,v_title,v_desc,coalesce(nullif(d->>'status',''),'todo'),coalesce(nullif(d->>'priority',''),'none'),nullif(d->>'due_date','')::date,nullif(d->>'due_time',''),nullif(d->>'recurrence_rule',''),
       CASE WHEN jsonb_typeof(d->'recurrence_days')='array' THEN ARRAY(SELECT value::integer FROM jsonb_array_elements_text(d->'recurrence_days')) ELSE NULL END,
       CASE WHEN jsonb_typeof(d->'subtasks')='array' THEN coalesce((SELECT jsonb_agg(s||jsonb_build_object('id',gen_random_uuid(),'done',false)) FROM jsonb_array_elements(d->'subtasks') s),'[]') ELSE '[]' END) RETURNING id INTO v_id;
   ELSIF d->>'kind'='note' THEN
     INSERT INTO public.notes(user_id,title,content,tags) VALUES(v_owner,v_title,nullif(d->>'content',''),CASE WHEN jsonb_typeof(d->'tags')='array' THEN ARRAY(SELECT value FROM jsonb_array_elements_text(d->'tags')) ELSE '{}' END) RETURNING id INTO v_id;
   ELSIF d->>'kind'='project' THEN
     INSERT INTO public.projects(user_id,title,description) VALUES(v_owner,v_title,nullif(d->>'description','')) RETURNING id INTO v_id;
     IF jsonb_typeof(d->'tasks_initial')='array' THEN
       FOR ti IN SELECT value FROM jsonb_array_elements(d->'tasks_initial') LIMIT 5 LOOP
         INSERT INTO public.tasks(user_id,title,priority,due_date) VALUES(v_owner,ti->>'title',coalesce(nullif(ti->>'priority',''),'none'),nullif(ti->>'due_date','')::date) RETURNING id INTO v_task;
         INSERT INTO public.entity_links(user_id,source_type,source_id,target_type,target_id) VALUES(v_owner,'task',v_task,'project',v_id);
       END LOOP;
     END IF;
   ELSE RAISE EXCEPTION 'Invalid draft kind'; END IF;
   IF nullif(d->>'project_id','') IS NOT NULL AND d->>'kind' IN ('task','note') THEN
     INSERT INTO public.entity_links(user_id,source_type,source_id,target_type,target_id) VALUES(v_owner,d->>'kind',v_id,'project',(d->>'project_id')::uuid);
   END IF;
   v_ids:=array_append(v_ids,v_id); v_kinds:=array_append(v_kinds,d->>'kind');
   v_result:=v_result||jsonb_build_array(jsonb_build_object('kind',d->>'kind','id',v_id,'title',v_title));
 END LOOP;
 v_idx:=0;
 FOR d IN SELECT value FROM jsonb_array_elements(p_drafts) LOOP
   v_idx:=v_idx+1;
   IF d->>'kind'='task' AND jsonb_typeof(d->'linked_to_index')='number' THEN
     IF (d->>'linked_to_index')::numeric <> trunc((d->>'linked_to_index')::numeric) THEN RAISE EXCEPTION 'Invalid link index'; END IF;
     IF (d->>'linked_to_index')::integer NOT BETWEEN 0 AND cardinality(v_ids)-1 OR v_kinds[(d->>'linked_to_index')::integer+1]<>'note' THEN RAISE EXCEPTION 'Invalid link target'; END IF;
     INSERT INTO public.entity_links(user_id,source_type,source_id,target_type,target_id) VALUES(v_owner,'task',v_ids[v_idx],'note',v_ids[(d->>'linked_to_index')::integer+1]);
   END IF;
 END LOOP;
 INSERT INTO public.capture_requests(user_id,request_id,result) VALUES(v_owner,p_request_id,v_result);
 RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.create_capture_batch(uuid,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.create_capture_batch(uuid,jsonb) TO authenticated;

CREATE TABLE public.entity_index_jobs(user_id uuid NOT NULL,entity_type text NOT NULL,entity_id uuid NOT NULL,entity_version timestamptz NOT NULL,state text NOT NULL DEFAULT 'pending',error_code text,PRIMARY KEY(user_id,entity_type,entity_id));
GRANT SELECT,INSERT,UPDATE,DELETE ON public.entity_index_jobs TO authenticated;
GRANT ALL ON public.entity_index_jobs TO service_role;
ALTER TABLE public.entity_index_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY entity_index_jobs_own ON public.entity_index_jobs FOR ALL TO authenticated USING(user_id=(select auth.uid())) WITH CHECK(user_id=(select auth.uid()));
CREATE TABLE public.entity_index_runs(user_id uuid PRIMARY KEY,lease_id uuid,lease_until timestamptz,paused_reason text);
GRANT SELECT,INSERT,UPDATE ON public.entity_index_runs TO authenticated;
GRANT ALL ON public.entity_index_runs TO service_role;
ALTER TABLE public.entity_index_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY entity_index_runs_own ON public.entity_index_runs FOR ALL TO authenticated USING(user_id=(select auth.uid())) WITH CHECK(user_id=(select auth.uid()));

CREATE OR REPLACE FUNCTION public.enqueue_entity_index()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE v_type text:=CASE TG_TABLE_NAME WHEN 'notes' THEN 'note' WHEN 'tasks' THEN 'task' ELSE 'project' END;
BEGIN
 INSERT INTO public.entity_index_jobs(user_id,entity_type,entity_id,entity_version,state)
 VALUES(NEW.user_id,v_type,NEW.id,NEW.updated_at,'pending')
 ON CONFLICT(user_id,entity_type,entity_id) DO UPDATE SET entity_version=EXCLUDED.entity_version,state='pending',error_code=NULL;
 RETURN NEW;
END;
$$;
CREATE TRIGGER enqueue_note_index AFTER INSERT OR UPDATE ON public.notes FOR EACH ROW EXECUTE FUNCTION public.enqueue_entity_index();
CREATE TRIGGER enqueue_task_index AFTER INSERT OR UPDATE ON public.tasks FOR EACH ROW EXECUTE FUNCTION public.enqueue_entity_index();
CREATE TRIGGER enqueue_project_index AFTER INSERT OR UPDATE ON public.projects FOR EACH ROW EXECUTE FUNCTION public.enqueue_entity_index();

CREATE OR REPLACE FUNCTION public.begin_entity_index_run(p_resume boolean DEFAULT false,p_all boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE v_owner uuid:=auth.uid(); r public.entity_index_runs; v_lease uuid:=gen_random_uuid();
BEGIN
 IF v_owner IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
 INSERT INTO public.entity_index_runs(user_id) VALUES(v_owner) ON CONFLICT DO NOTHING;
 SELECT * INTO r FROM public.entity_index_runs WHERE user_id=v_owner FOR UPDATE;
 IF r.lease_until>now() OR (r.paused_reason IS NOT NULL AND NOT p_resume) THEN RETURN NULL; END IF;
 UPDATE public.entity_index_runs SET lease_id=v_lease,lease_until=now()+interval '15 minutes',paused_reason=NULL WHERE user_id=v_owner;
 IF p_all THEN
 INSERT INTO public.entity_index_jobs(user_id,entity_type,entity_id,entity_version,state)
 SELECT user_id,kind,id,updated_at,'pending' FROM (
 SELECT user_id,'note' kind,id,updated_at,archived FROM public.notes UNION ALL SELECT user_id,'task',id,updated_at,archived FROM public.tasks UNION ALL SELECT user_id,'project',id,updated_at,archived FROM public.projects) e
 WHERE user_id=v_owner AND NOT archived
 ON CONFLICT(user_id,entity_type,entity_id) DO UPDATE SET entity_version=EXCLUDED.entity_version,state='pending',error_code=NULL;
 END IF;
 RETURN v_lease;
END;
$$;
REVOKE ALL ON FUNCTION public.begin_entity_index_run(boolean,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.begin_entity_index_run(boolean,boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.commit_entity_index(p_type text,p_id uuid,p_version timestamptz,p_hash text,p_preview text,p_vector double precision[],p_lease uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,extensions AS $$
DECLARE v_owner uuid:=auth.uid(); v_version timestamptz;
BEGIN
 PERFORM 1 FROM public.entity_index_runs WHERE user_id=v_owner AND lease_id=p_lease AND lease_until>now() AND paused_reason IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Index lease expired'; END IF;
 CASE p_type
 WHEN 'note' THEN SELECT updated_at INTO v_version FROM public.notes WHERE id=p_id AND user_id=v_owner AND NOT archived FOR UPDATE;
 WHEN 'task' THEN SELECT updated_at INTO v_version FROM public.tasks WHERE id=p_id AND user_id=v_owner AND NOT archived FOR UPDATE;
 WHEN 'project' THEN SELECT updated_at INTO v_version FROM public.projects WHERE id=p_id AND user_id=v_owner AND NOT archived FOR UPDATE;
 ELSE RAISE EXCEPTION 'Invalid entity type'; END CASE;
 IF v_version IS NULL OR v_version<>p_version THEN RETURN false; END IF;
 PERFORM public.upsert_entity_embedding(p_type,p_id,p_hash,p_preview,p_vector);
 UPDATE public.entity_index_jobs SET state='completed',error_code=NULL WHERE user_id=v_owner AND entity_type=p_type AND entity_id=p_id AND entity_version=p_version;
 RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.commit_entity_index(text,uuid,timestamptz,text,text,double precision[],uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.commit_entity_index(text,uuid,timestamptz,text,text,double precision[],uuid) TO authenticated;
