export const contextKinds = ['L1', 'list', 'detail', 'history', 'search'] as const;
export const contextLevels = ['L1', 'L2', 'L3', 'direct'] as const;
export type ContextKind = typeof contextKinds[number];
export type ContextLevel = typeof contextLevels[number];
