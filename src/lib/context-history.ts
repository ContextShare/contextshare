import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from './db';
import { LifecycleError } from './session-writer-lock';
import { conversationTurn } from './task-context';

type Row = {id:string;ordinal:number;role:string;content:string;truncated:boolean;created_at:string};

type Page = {
  hash:string; source:string; cursor:string|null; after:number; limit:number;
  onlyConversation:boolean; freezeConversation:boolean;
};

// Normal transcripts retain their complete frozen rows. Very large sources
// would otherwise copy tens of MiB (often mostly tool results) for a single
// page or hit the old 20,000-row limit. Freeze the order, role and row
// identity instead. Never silently substitute an edited or deleted message.
export async function historySnapshot({hash,source,cursor,after,limit,onlyConversation,freezeConversation}:Page) {
  if (cursor===null) {
    const included = sql`m.session_id=${source} ${freezeConversation ? sql`AND ${conversationTurn}` : sql``}`;
    await db.execute(sql`
      INSERT INTO context_history_snapshots(grant_hash,source_id,id,rows_json)
      WITH bounds AS (
        SELECT count(*) AS n, coalesce(sum(bytes),0) AS bytes FROM (
          SELECT octet_length(m.content) AS bytes FROM messages m
          WHERE ${included} AND NOT EXISTS(
            SELECT FROM context_history_snapshots WHERE grant_hash=${hash} AND source_id=${source})
          LIMIT 100001) visible
      )
      SELECT ${hash},${source},${randomUUID()}::uuid,
        CASE WHEN n>20000 OR bytes>33554432 THEN
          jsonb_build_object('index', (SELECT jsonb_agg(jsonb_build_object(
            'id',m.id,'ordinal',m.ordinal,'role',m.role,'version',m.xmin::text) ORDER BY m.ordinal)
            FROM messages m WHERE ${included}))
        ELSE (SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY ordinal),'[]')
          FROM (SELECT m.id,m.ordinal,m.role,left(m.content,32768) AS content,
            length(m.content)>32768 AS truncated,m.created_at FROM messages m WHERE ${included}) page)
        END
      FROM bounds WHERE n<=100000 AND NOT EXISTS (
        SELECT FROM context_history_snapshots WHERE grant_hash=${hash} AND source_id=${source})
      ON CONFLICT DO NOTHING`);
  }
  const [frozen] = await db.execute<{id:string; indexed:boolean}>(sql`
    SELECT id,jsonb_typeof(rows_json)='object' AS indexed FROM context_history_snapshots
    WHERE grant_hash=${hash} AND source_id=${source}`);
  if(!frozen || (cursor!==null && cursor!==frozen.id)) {
    throw new LifecycleError(cursor===null?'CONTEXT_SNAPSHOT_TOO_LARGE':'INVALID_CONTEXT_SNAPSHOT',cursor===null?413:400);
  }
  const snapshot = frozen.id;
  const page = sql`s.id=${snapshot} AND s.grant_hash=${hash} AND s.source_id=${source}
    ${onlyConversation ? sql`AND ${conversationTurn}` : sql``}
    AND m.ordinal>${after} ORDER BY m.ordinal LIMIT ${limit+1}`;
  if (!frozen.indexed) {
    const rows = await db.execute<Row>(sql`SELECT m.* FROM context_history_snapshots s,
      jsonb_to_recordset(s.rows_json) m(id text,ordinal int,role text,content text,truncated boolean,created_at text)
      WHERE ${page}`);
    return {snapshot,rows:Array.from(rows)};
  }
  const rows = await db.execute<Row>(sql`
    WITH selected AS (
      SELECT m.* FROM context_history_snapshots s,
        jsonb_to_recordset(s.rows_json->'index') m(id text,ordinal int,role text,version text)
      WHERE ${page}
    )
    SELECT m.id,m.ordinal,m.role,left(m.content,32768) AS content,
      length(m.content)>32768 AS truncated,m.created_at
    FROM selected p LEFT JOIN messages m ON m.id=p.id AND m.session_id=${source}
      AND m.ordinal=p.ordinal AND m.role=p.role AND m.xmin::text=p.version
    ORDER BY p.ordinal`);
  if (rows.some(row=>!row.id)) throw new LifecycleError('CONTEXT_SNAPSHOT_CHANGED',409);
  return {snapshot,rows:Array.from(rows)};
}
