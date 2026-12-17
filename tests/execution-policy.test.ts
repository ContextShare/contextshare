import { NextRequest } from 'next/server';
import { expect, it } from 'vitest';
import { POST } from '../src/app/api/v1/service/execution/route';

it.each(['exec','process','read','write','edit','apply_patch','sessions_spawn','sessions_yield','pcp_execute'])(
  'denies the retired %s permission without contacting a service or looking up a policy', async tool_name => {
    const response = await POST(new NextRequest('https://pcp.test/api/v1/service/execution', {
      method: 'POST', body: JSON.stringify({session_key:'agent:astrbot-exec:legacy',tool_name}),
    }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({allowed:false,code:'EXECUTION_DENIED',error:expect.any(String)});
  },
);
