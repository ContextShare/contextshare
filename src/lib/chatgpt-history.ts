import { z } from 'zod';
import { importSchema, maxBatchBytes, maxBatchMessages, uuid, type Batch } from './chatgpt-contract';
import { redactSecrets } from './ingest-export';

type Turn = Batch['messages'][number];
type Tool = NonNullable<Turn['tool_calls']>[number];
type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => value && typeof value === 'object' ? value as Fields : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';
function id(value: unknown) {
  const parsed = uuid.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
const epoch = (n: unknown) => typeof n === 'number' && n >= 946684800 && n <= 4102444800
  ? new Date(n * 1000).toISOString() : undefined;
const clean = (value: string) => redactSecrets(value).text
  .replace(/\b(?:sk-[\w-]{20,}|gh[pousr]_[a-z0-9]{30,}|github_pat_\w{40,})\b/gi,'<REDACTED>')
  .replace(/^([ \t]*(?:Cookie|Set-Cookie|Authorization)[ \t]*:).*$/gim,'$1 <REDACTED>');
const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const positive = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;

function usage(value: unknown) {
  const u = fields(value);
  const counts = {
    input_tokens: positive(u.input_tokens ?? u.prompt_tokens),
    output_tokens: positive(u.output_tokens ?? u.completion_tokens),
    cached_tokens: positive(u.cached_tokens ?? fields(u.input_tokens_details ?? u.prompt_tokens_details).cached_tokens),
    reasoning_tokens: positive(u.reasoning_tokens ?? fields(u.output_tokens_details ?? u.completion_tokens_details).reasoning_tokens),
    total_tokens: positive(u.total_tokens),
  };
  return Object.values(counts).some(n => n !== undefined) ? counts : undefined;
}

// Follow the selected branch only. Never copy instructions, hidden messages,
// reasoning summaries, files, tool arguments or raw tool output from an archive.
function fromArchive(row: Fields): Batch | undefined {
  const mapping = fields(row.mapping), path: Fields[] = [];
  const seen = new Set<string>();
  for (let cursor = text(row.current_node); cursor;) {
    if (seen.has(cursor) || !Object.hasOwn(mapping,cursor)) throw Error('Invalid conversation branch');
    seen.add(cursor);
    const node = fields(mapping[cursor]);
    path.push(node);
    cursor = text(node.parent);
  }
  const messages: Turn[] = [];
  const calls: Tool[] = [];
  for (const node of path.reverse()) {
    const m = fields(node.message), author = fields(m.author), meta = fields(m.metadata), body = fields(m.content);
    const role = author.role;
    if (meta.is_visually_hidden_from_conversation || m.channel === 'analysis') continue;
    // An interrupted request can have tools but no answer. A new prompt,
    // including one without exportable text, starts a separate turn.
    if (role === 'user') calls.length = 0;
    const recipient = text(m.recipient);
    if (role === 'tool' || (role === 'assistant' && recipient && recipient !== 'all')) {
      const name = role === 'tool' ? text(author.name) : recipient;
      const rawId = text(meta.tool_call_id ?? meta.call_id);
      const cid = /^[a-zA-Z0-9_.:-]{1,128}$/.test(rawId) && clean(rawId) === rawId ? rawId : undefined;
      let tool = cid ? calls.find(c => c.id === cid) : undefined;
      // Some archives first report the call ID on the result. Pair it with
      // one outstanding invocation, never a completed call or a different ID.
      if (!tool && role === 'tool') {
        tool = calls.find(c => c.name === name && c.state === 'running' && (!cid || !c.id));
      }
      if (!tool && /^[a-zA-Z0-9_.:+ /-]{1,100}$/.test(name) && clean(name) === name) {
        tool = {name};
        calls.push(tool);
      }
      if (tool) {
        if (cid) tool.id = cid;
        const at = epoch(m.create_time);
        if (at) tool[role === 'tool' ? 'end_ms' : 'start_ms'] = Date.parse(at);
        tool.state = m.status === 'failed' ? 'failed' : role !== 'tool' ? 'running'
          : m.status === 'finished_successfully' ? 'complete' : 'unknown';
      }
      continue;
    }
    if ((role !== 'user' && role !== 'assistant') || !['text','multimodal_text'].includes(text(body.content_type))
        || !Array.isArray(body.parts)) continue;
    const content = body.parts.filter(p=>typeof p === 'string').join('\n');
    if (!content.trim()) continue;
    const model = text(meta.model_slug) || text(m.model);
    messages.push({id:uuid.parse(m.id ?? node.id),role,content,model:model || undefined,
      provider_timestamp:epoch(m.create_time),parent_id:id(node.parent),
      usage:usage(meta.usage ?? m.usage),duration_ms:positive(meta.duration_ms),
      tool_calls:role === 'assistant' && calls.length ? calls.splice(0) : undefined});
  }
  if (!messages.length) return;
  const project = text(row.project_id ?? row.gizmo_id);
  return {conversation_id:uuid.parse(row.conversation_id ?? row.id),title:text(row.title) || undefined,
    project_id:project.startsWith('g-p-') ? project : undefined,
    project_label:text(row.project_label ?? row.project_name) || undefined,
    created_at:epoch(row.create_time),updated_at:epoch(row.update_time),
    active_leaf_id:id(row.current_node),messages};
}

const input = z.union([z.array(z.record(z.unknown())),z.record(z.unknown()).transform(v=>[v])]);

/** Build the entire plan before starting any network request. Preserve turn
 * order and stable ordering of undated conversations supplied by the caller. */
export function historyPlan(source: string) {
  const conversations: Batch[] = [];
  let skipped = 0, redactions = 0, turns = 0;
  function redact(value: string) {
    const result = clean(value);
    if (result !== value) redactions++;
    return result;
  }
  for (const row of input.parse(JSON.parse(source))) {
    const data = row.mapping ? fromArchive(row) : row;
    if (!data) { skipped++; continue; }
    if (!Array.isArray(data.messages) || !data.messages.length) throw Error('Missing messages');
    const {messages, ...header} = data;
    const title = text(header.title).replace(/[\x00-\x1f\x7f]/g,' ').trim();
    const label = text(header.project_label);
    if (title) header.title = redact(title).slice(0,200).replace(/[\ud800-\udbff]$/,'');
    if (label && redact(label) !== label) delete header.project_label;
    const chunks: Batch[] = [];
    for (let i=0; i<messages.length; i+=maxBatchMessages) {
      const batch = importSchema.parse({...header,messages:messages.slice(i,i+maxBatchMessages)});
      for (const message of batch.messages) {
        message.content = redact(message.content);
        if (message.model && redact(message.model) !== message.model) delete message.model;
      }
      chunks.push(batch);
    }
    conversations.push({...chunks[0],messages:chunks.flatMap(c=>c.messages)});
    turns += messages.length;
  }
  if (!conversations.length) throw Error('No visible text turns');
  const time = (c: Batch) => Date.parse(c.created_at ?? c.messages.find(m=>m.provider_timestamp)?.provider_timestamp
    ?? c.updated_at ?? '') || Infinity;
  const batches: Batch[] = [];
  for (const {messages,following_message_ids,...header} of conversations.sort((a,b)=>time(a)-time(b))) {
    let batch: Batch = {...header,messages:[]};
    const empty = size(batch);
    let bytes = empty;
    function finish(offset: number) {
      // An older page can end just before a previously imported turn. Give
      // the server a bounded lookahead without duplicating text or receipts.
      const upcoming = messages.slice(offset,offset+maxBatchMessages).map(m=>m.id);
      const ids = [...new Set([...upcoming,...(following_message_ids ?? [])])].slice(0,maxBatchMessages);
      if (!batch.messages.some(m=>ids.includes(m.id))) {
        while (ids.length && bytes + size({following_message_ids:ids}) - 1 > maxBatchBytes) ids.pop();
        if (ids.length) batch.following_message_ids = ids;
      }
      batches.push(batch);
    }
    for (const [index,turn] of messages.entries()) {
      const extra = size(turn);
      if (empty + extra > maxBatchBytes) throw Error('Message exceeds batch limit');
      if (batch.messages.length === maxBatchMessages || (batch.messages.length>0 && bytes + extra + 1 > maxBatchBytes)) {
        finish(index);
        batch = {...header,messages:[]};
        bytes = empty;
      }
      bytes += extra + Number(batch.messages.length > 0);
      batch.messages.push(turn);
    }
    finish(messages.length);
  }
  return {batches,conversations:conversations.length,turns,skipped,redactions};
}
