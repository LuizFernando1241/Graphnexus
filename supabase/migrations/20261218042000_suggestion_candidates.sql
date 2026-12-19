CREATE OR REPLACE FUNCTION public.link_suggestion_candidates(p_type text,p_id uuid,p_limit integer DEFAULT 8,p_min_score double precision DEFAULT 0.72)
RETURNS TABLE(entity_type text,entity_id uuid,content_preview text,similarity double precision)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public,extensions AS $$
 SELECT m.* FROM public.entity_embeddings src
 CROSS JOIN LATERAL public.match_entities(src.embedding,30,p_type,p_id) m
 WHERE src.user_id=(select auth.uid()) AND src.entity_type=p_type AND src.entity_id=p_id
 AND public.owns_active_entity(src.entity_type,src.entity_id,src.user_id)
 AND m.similarity>=greatest(0,least(coalesce(p_min_score,0.72),1))
 AND NOT EXISTS(SELECT 1 FROM public.entity_links l WHERE l.user_id=src.user_id AND ((l.source_type=p_type AND l.source_id=p_id AND l.target_type=m.entity_type AND l.target_id=m.entity_id) OR (l.target_type=p_type AND l.target_id=p_id AND l.source_type=m.entity_type AND l.source_id=m.entity_id)))
 AND NOT EXISTS(SELECT 1 FROM public.link_suggestions l WHERE l.user_id=src.user_id AND ((l.source_type=p_type AND l.source_id=p_id AND l.target_type=m.entity_type AND l.target_id=m.entity_id) OR (l.target_type=p_type AND l.target_id=p_id AND l.source_type=m.entity_type AND l.source_id=m.entity_id)))
 ORDER BY m.similarity DESC LIMIT greatest(1,least(coalesce(p_limit,8),20));
$$;
REVOKE ALL ON FUNCTION public.link_suggestion_candidates(text,uuid,integer,double precision) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.link_suggestion_candidates(text,uuid,integer,double precision) TO authenticated;
