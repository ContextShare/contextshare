import type { TokenStatus } from './token-expiration';

export const webPluginProviders = ['chatgpt'] as const;
export type WebPluginProvider = typeof webPluginProviders[number];

export type WebPluginToken = {
  id: string;
  name: string;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  status: TokenStatus;
};

export type WebPlugin = {
  id: WebPluginProvider;
  name: string;
  scope: string;
  tokens: WebPluginToken[];
};

export type WebPlugins = {providers: WebPlugin[]};
