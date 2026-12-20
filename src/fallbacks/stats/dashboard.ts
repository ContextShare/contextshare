const disabled = {enabled: false, open: false, change(_open: boolean) {}, reset() {}};

export function useDashboardStats(_urlSessionId: string, _selectedId: string | undefined, _signedIn: boolean) {
  return disabled;
}
