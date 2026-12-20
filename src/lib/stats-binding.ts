export type BindingCandidate = {
  id: string;
  title: string;
  source_id: string | null;
  source_title: string | null;
  exact: boolean;
  mirror: boolean;
  unowned: boolean;
  archived: boolean;
  messages: number;
  provider: string | null;
  revision: string;
  action: 'claim' | 'restore' | 'move' | null;
  reason: string | null;
};
