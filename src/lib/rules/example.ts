import type { RuleInput, RuleNode } from './index.mjs';

// Fixed demonstration data. The browser supplies only a subset of these
// sample paths and a byte limit. Neither side reads the user's workspace.
export const samplePaths = ['src/ui/Cart.tsx', 'src/api/cart.ts', 'docs/checkout.md', 'README.md'] as const;
export type SamplePath = typeof samplePaths[number];
export const maxSampleBytes = 512;
export const sampleProject = 'checkout';
export const sampleRules: RuleNode[] = [
  {
    id: 'team', revision: 3, projectId: null, status: 'published', mandatory: true,
    source: 'shared/review.md', text: 'Review the diff and run the affected tests.',
    children: [{ id: 'checkout', revision: 2 }],
  },
  {
    id: 'checkout', revision: 2, projectId: sampleProject, status: 'published', mandatory: false,
    source: 'checkout/defaults.md', text: 'Use the checkout sandbox for sample transactions.',
    children: [{ id: 'api', revision: 2 }, { id: 'docs', revision: 1 }, { id: 'ui', revision: 4 }],
  },
  {
    id: 'api', revision: 2, projectId: sampleProject, status: 'published', mandatory: true,
    source: 'checkout/api.md', paths: ['src/api/**'], text: 'Test the response to an empty cart and an expired payment.',
  },
  {
    id: 'docs', revision: 1, projectId: sampleProject, status: 'published', mandatory: false,
    source: 'checkout/docs.md', paths: ['docs/**'], text: 'Check that each documented step works in a fresh cart.',
  },
  {
    id: 'ui', revision: 4, projectId: sampleProject, status: 'published', mandatory: false,
    source: 'checkout/ui.md', paths: ['src/ui/**'], text: 'Verify keyboard focus after removing the last item.',
  },
];

export function sampleInput(paths: SamplePath[] | null, maxBytes: number): RuleInput {
  return {
    projectId: sampleProject, nodes: sampleRules,
    bindings: [{ projectId: sampleProject, id: 'team', revision: 3 }],
    paths, maxBytes,
  };
}
