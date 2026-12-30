export const user = (content: string) => ({ role: 'user' as const, content });
export const assistant = (content: string) => ({ role: 'assistant' as const, content });
export const exchange = (question: string, answer: string) => [user(question), assistant(answer)];
