import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SESSION_TITLE,
  DEFAULT_TOPIC_TITLE,
  generateUniqueSlug,
  generateUniqueTitle,
  normalizeTitle,
  slugify,
} from '../src/lib/naming';

describe('naming', () => {
  describe('normalizeTitle', () => {
    it('trims and collapses whitespace, preserving hyphens', () => {
      expect(normalizeTitle('  Route   B-Build  ')).toBe('Route B-Build');
    });

    it.each(['', null, undefined])('returns an empty string for %o', input => {
      expect(normalizeTitle(input)).toBe('');
    });
  });

  describe('one-click default names', () => {
    it('uses the default when no base is given', () => {
      expect(generateUniqueTitle('', [], DEFAULT_TOPIC_TITLE)).toBe('New Topic');
      expect(generateUniqueTitle(undefined, [], DEFAULT_SESSION_TITLE)).toBe('New Session');
    });

    it('auto-suffixes successive defaults', () => {
      const existing = ['New Topic'];
      expect(generateUniqueTitle('', existing, DEFAULT_TOPIC_TITLE)).toBe('New Topic 2');
      existing.push('New Topic 2');
      expect(generateUniqueTitle('', existing, DEFAULT_TOPIC_TITLE)).toBe('New Topic 3');
    });
  });

  describe('duplicate title suffixing', () => {
    it.each([
      { name: 'keeps a unique title unchanged', input: 'Research', existing: ['Other'], expected: 'Research' },
      { name: 'suffixes a duplicate (case-insensitive)', input: 'Research', existing: ['research'], expected: 'Research 2' },
      { name: 'normalizes an AI-suggested duplicate session title', input: '  Route B Build Prompt ',
        existing: ['Route B Build Prompt'], expected: 'Route B Build Prompt 2' },
    ])('$name', ({ input, existing, expected }) => {
      expect(generateUniqueTitle(input, existing)).toBe(expected);
    });

    it('reserves space for suffixes without splitting a character or reusing a truncated name', () => {
      const stem = 'a'.repeat(197);
      const name = stem + '\u{10400}b';
      expect(generateUniqueTitle(name, [name, `${stem} 2`], DEFAULT_SESSION_TITLE, 200)).toBe(`${stem} 3`);
    });
  });

  describe('slugify and unique slugs', () => {
    it('slugifies a title', () => {
      expect(slugify('Route B Build!')).toBe('route-b-build');
    });

    it('suffixes duplicate slugs', () => {
      expect(generateUniqueSlug('Research', ['research'])).toBe('research-2');
    });
  });
});
