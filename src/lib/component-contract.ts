export const componentIds = ['contextapproval', 'contextartifacts', 'contextrules', 'contextsearch', 'contextstats'] as const;
export type ComponentId = typeof componentIds[number];

export interface ComponentSetting {
  id: ComponentId;
  /** Deployment policy, independent of the user's preference. */
  available: boolean;
  /** Personal choice, defaulting to true if unset. */
  preferred: boolean;
  /** Effective value after applying deployment policy. */
  enabled: boolean;
}

export interface ComponentSettings {
  editable: boolean;
  components: ComponentSetting[];
}
