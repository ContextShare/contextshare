import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { ImportFailure, importError, importResponse, readImportBody } from './chatgpt-import-http';
import { disconnectImportToken, issueImportToken, listImportTokens, withImportOwner } from './chatgpt-import-tokens';
import { db, type Tx } from './db';
import { parseSecureUrl } from './oidc-config';
import { webPluginProviders, type WebPlugin, type WebPluginProvider, type WebPluginToken, type WebPlugins } from './web-plugins-contract';

type Provider = Pick<WebPlugin, 'name' | 'scope'> & {
  list: (tx: Tx, owner: string) => Promise<WebPluginToken[]>;
  activate: (tx: Tx, owner: string, hash: string) => Promise<Pick<WebPluginToken, 'id' | 'expires_at'>>;
  disconnect: (tx: Tx, request: Request) => Promise<object>;
};

// Each browser provider issues its own narrow credential. No plugin instance,
// device capability, session selection or upload permission comes from the client.
export const webPlugins: Record<WebPluginProvider, Provider> = {
  chatgpt: {
    name:'ChatGPT', scope:'chatgpt:import', list:listImportTokens,
    activate:(tx,owner,hash)=>issueImportToken(tx,owner,hash,{name:'ChatGPT browser',expires_in:'30d'}),
    disconnect:disconnectImportToken,
  },
};

export const providerSchema = z.object({provider:z.enum(webPluginProviders)}).strict();

function secureWebRequest(request: NextRequest) {
  if (request.nextUrl.protocol==='https:') return true;
  // Next can use its listener address for the URL in a loopback fixture.
  // Never let a loopback Host header relax a public deployment's policy.
  const configured = process.env.PCP_APP_URL?.trim();
  const origin = parseSecureUrl(configured || request.nextUrl.origin);
  return request.nextUrl.protocol==='http:' && origin?.protocol==='http:' &&
    (request.headers.get('host') || request.nextUrl.host)===origin.host;
}

export function webPluginRoute(handle: (request: NextRequest) => Promise<Response>) {
  return async (request: NextRequest) => {
    if (!secureWebRequest(request)) {
      return importResponse({code:'HTTPS_REQUIRED',error:'Open the secure HTTPS address to connect a browser.'},400);
    }
    if (request.nextUrl.search) return importResponse({code:'INVALID_REQUEST',error:'Remove query parameters from this request.'},400);
    try {
      return await handle(request);
    } catch (error) {
      return importError(error);
    }
  };
}

export async function pluginBody<T extends z.ZodTypeAny>(request: Request, schema: T): Promise<z.output<T>> {
  try {
    return await readImportBody(request,schema);
  } catch (error) {
    if (error instanceof ImportFailure && error.status===400) {
      throw new ImportFailure(400,'INVALID_REQUEST','Check the browser provider and request fields.');
    }
    throw error;
  }
}

export const listWebPlugins = webPluginRoute(request => withImportOwner(request,async()=>undefined,
  async (tx,owner): Promise<WebPlugins> => {
    const providers: WebPlugin[] = [];
    for (const id of webPluginProviders) {
      const {name,scope,list} = webPlugins[id];
      providers.push({id,name,scope,tokens:await list(tx,owner)});
    }
    return {providers};
  }));

export const disconnectWebPlugin = webPluginRoute(async request => {
  const {provider} = await pluginBody(request,providerSchema);
  return importResponse(await db.transaction(tx=>webPlugins[provider].disconnect(tx,request)));
});
