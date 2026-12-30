import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const migration = readFileSync('drizzle/034_task_versions.sql', 'utf8');
const route = readFileSync('src/app/api/v1/tasks/[id]/versions/[versionId]/revert/route.ts', 'utf8');
const detail = readFileSync('src/components/tasks/detail/task-description.tsx', 'utf8');
const descriptions = readFileSync('src/components/tasks/detail/task-description-history.tsx', 'utf8');
const taskHistory = readFileSync('src/components/tasks/detail/task-version-history.tsx', 'utf8');

describe('task version history', () => {
  it('defines an append-only snapshot ledger and direct-SQL capture triggers', () => {
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS task_versions');
    expect(migration).toContain('CREATE TRIGGER pcp_task_version_capture');
    expect(migration).toContain('CREATE TRIGGER pcp_task_session_version_capture');
    expect(migration).toContain('WHERE NOT EXISTS');
    expect(migration).not.toMatch(/DELETE FROM task_versions|DROP TABLE task_versions/);
  });

  it('requires explicit confirmation before a revert', () => {
    expect(route).toContain('revertTaskVersionSchema');
    expect(route).toContain('confirm must be true');
    expect(route).toContain('authorizeTaskWrite');
    expect(descriptions).toContain('confirmRestore="Apply this description as a new version? All earlier versions will stay available.');
    expect(descriptions).toContain("from '@cdk/history'");
    expect(taskHistory).toContain("from '@cdk/history'");
    expect(taskHistory).toContain('confirmRestore="Apply the saved task fields as a new version?');
    expect(taskHistory).toContain('confirm:true,version_id:item.id,expected_revision');
    expect(detail).toContain('onRestore={restore}');
  });
});
