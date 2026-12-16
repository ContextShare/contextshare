import { taskContext } from '../core/task-context.mjs';

export const PcpTaskContext=async({client,directory})=>{
  // The first transform for a session may follow a process restart without
  // a prior disposal event. Complete compactions reset only that session.
  const live=new Map();
  async function close(id){
    if(live.delete(id))await taskContext({adapter:'opencode',id,end:true});
  }
  return {
    'experimental.chat.system.transform':async({sessionID:id},output)=>{
      if(!id)return;
      try {
        const {data}=await client.session.get({path:{id}});
        if(!data || data.metadata?.imported)return;
        const reset=live.get(id) ?? true;
        live.set(id,false);
        const text=await taskContext({adapter:'opencode',id,parent:data.parentID,cwd:data.directory || directory,reset});
        if(text)output.system.push(text);
      }catch{
        if(live.has(id))live.set(id,true);
        console.warn('Unable to load shared goals: OpenCode / PCP connection or lease unavailable.');
      }
    },
    event:async({event})=>{
      if(event.type==='session.compacted' && live.has(event.properties.sessionID))live.set(event.properties.sessionID,true);
      if(event.type==='session.deleted')await close(event.properties.info.id);
      if(event.type==='server.instance.disposed')await Promise.allSettled([...live.keys()].map(close));
    },
  };
};
