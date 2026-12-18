import type { PaperBindingRequest } from './paperVersions';

export const paperAssistant = $state<{ task: { root: string; request: PaperBindingRequest } | null }>({ task: null });
