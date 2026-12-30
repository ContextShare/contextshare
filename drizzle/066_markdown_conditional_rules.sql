-- Older project instructions were read-only snapshots. Preserve those rows,
-- their bodies and all publication decisions. A converted rule starts as an
-- editable draft. Publishing it and deciding when it applies remain separate.
WITH heads AS MATERIALIZED (
  SELECT n.id,n.owner_id,n.project_id,n.repository,n.kind,n.source_key,
    v.revision,v.title,v.state,v.digest,v.paths,v.applicability,v.source,v.citation,v.rationale
  FROM rule_nodes n JOIN projects p ON p.id=n.project_id AND p.canonical_key=n.repository
  JOIN users u ON u.id=n.owner_id AND (p.owner_user_id=u.id OR (p.owner_user_id IS NULL AND u.is_admin))
  JOIN LATERAL (
    SELECT * FROM rule_revisions r WHERE r.owner_id=n.owner_id AND r.node_id=n.id
    ORDER BY r.revision DESC LIMIT 1
  ) v ON true
  WHERE n.task_id IS NULL AND NOT p.archived
), candidates AS (
  SELECT h.*,
    CASE WHEN h.kind='addition' THEN coalesce(h.citation->>'path',
      substring(h.rationale FROM '^Review imported (?:checkout|local) file (.+) against base commit [0-9a-f]{40,64}[.]$'))
      ELSE h.source_key END AS path
  FROM heads h JOIN rule_bodies b ON b.owner_id=h.owner_id AND b.digest=h.digest
  LEFT JOIN rule_source_scans s ON s.owner_id=h.owner_id AND s.project_id=h.project_id AND s.repository=h.repository
  WHERE encode(sha256(convert_to(b.body,'UTF8')),'hex')=h.digest
    AND btrim(b.body,chr(65279)) ~ '[^[:space:]]'
    AND (
      (h.kind IN ('git','shared') AND h.state='mirror' AND h.source->>'path'=h.source_key
        AND (s.status IS DISTINCT FROM 'checked' OR EXISTS (
          SELECT FROM jsonb_array_elements(s.files) f
          WHERE f->>'path'=h.source_key AND f->>'digest'=h.digest)))
      OR (h.kind='addition' AND h.state='draft'
        AND (h.citation IS NOT NULL OR (h.revision=1 AND substr(h.id::text,15,1)='8'))
        AND (h.applicability IS NULL OR h.applicability !~ '[^[:space:]]' OR h.applicability IN (
          'When working in the repository scope of this Git mirror.', 'When in the repository.',
          'When working in this repository.')))
    )
), scoped AS (
  SELECT c.*,
    CASE WHEN c.paths<>'[]'::jsonb OR c.kind='addition' THEN c.paths
      -- The old shared instructions directory was a project-level include.
      WHEN c.path !~ '/' OR (c.kind='shared' AND c.path ~* '^([.]agents|([.]guidelines/)?agents[.]md)/agents[.]md$')
        THEN '[]'::jsonb
      ELSE jsonb_build_array(regexp_replace(c.path,'/[^/]+$','/**')) END AS filters
  FROM candidates c
  WHERE c.path ~* '(^|/)agents?[.]md$' AND c.path !~ '(^|/)[.]{0,2}/'
    AND c.path !~ '[[:cntrl:]\\:*?\[\]{}]' AND c.path=btrim(c.path)
), prepared AS (
  SELECT s.*,
    CASE WHEN s.applicability ~ '[^[:space:]]' AND s.applicability NOT IN (
        'When working in the repository scope of this Git mirror.', 'When in the repository.',
        'When working in this repository.') THEN s.applicability
      WHEN s.filters<>'[]'::jsonb THEN 'When the task changes files matching the listed paths.'
      ELSE 'When working on this project.' END AS condition,
    CASE WHEN s.kind='addition' AND s.title !~* 'agents?[.]md$' THEN s.title
      WHEN s.path !~ '/' THEN 'Project instructions'
      WHEN s.kind='shared' AND s.filters='[]'::jsonb THEN 'Shared project instructions'
      ELSE 'Instructions for ' || right(regexp_replace(s.path,'/[^/]+$',''),35) END AS label
  FROM scoped s
), unmatched AS (
  -- A manually edited or retired copy still owns its source. Check its first
  -- revision as well as the latest one. A different project or owner never
  -- participates in this decision, even for byte-identical Markdown.
  SELECT DISTINCT ON (p.owner_id,p.project_id,p.repository,p.digest,p.filters,p.condition) p.*
  FROM prepared p WHERE p.kind IN ('git','shared') AND NOT EXISTS (
    SELECT FROM heads a JOIN rule_revisions r ON r.owner_id=a.owner_id AND r.node_id=a.id
      AND r.revision IN (1,a.revision)
    WHERE a.kind='addition' AND a.owner_id=p.owner_id AND a.project_id=p.project_id AND a.repository=p.repository
      AND ((r.digest=p.digest AND r.paths=p.filters)
        OR (r.citation->>'path'=p.path AND r.citation->>'repository' IN (p.repository,p.source->>'repository'))
        OR (substr(a.id::text,15,1)='8' AND r.revision=1
          AND substring(r.rationale FROM '^Review imported (?:checkout|local) file (.+) against base commit [0-9a-f]{40,64}[.]$')=p.path))
  )
  ORDER BY p.owner_id,p.project_id,p.repository,p.digest,p.filters,p.condition,p.path,p.id
), pending AS MATERIALIZED (
  SELECT m.*,gen_random_uuid() AS new_id,
    row_number() OVER (PARTITION BY m.owner_id,m.project_id,m.label ORDER BY m.path,m.id)
      + (SELECT count(*) FROM heads a WHERE a.kind='addition' AND a.owner_id=m.owner_id
          AND a.project_id=m.project_id AND a.title=m.label) AS label_number
  FROM unmatched m
), created AS (
  INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
    SELECT new_id,owner_id,project_id,repository,'addition' FROM pending RETURNING id
)
INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability,citation)
  SELECT p.owner_id,p.new_id,1,
    CASE WHEN p.label_number=1 THEN p.label ELSE p.label || ' (' || p.label_number || ')' END,
    'draft',p.digest,p.filters,'Review the imported Markdown instructions.',p.condition,
    p.source || jsonb_build_object('digest',p.digest)
  FROM pending p JOIN created c ON c.id=p.new_id
  UNION ALL
  SELECT owner_id,id,revision+1,label,'draft',digest,filters,
    'Set an explicit condition for the imported instructions.',condition,citation
  FROM prepared WHERE kind='addition';

INSERT INTO schema_migrations(version,checksum) VALUES ('066_markdown_conditional_rules','markdown_conditional_rules_v1')
  ON CONFLICT DO NOTHING;
