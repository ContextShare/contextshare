import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  approvalFolderLink, approvalFolderParams, approvalFolderQuery, approvalUpload, matchesPin, parseDemo, previewLink, previewSource, visualFor,
} from '../src/lib/artifact-preview';

const task = 'tsk_example';
const approval = '9d997fb2-f6ad-4cdd-b193-ccce6e18b1c1';
const asset_id = 'c1fa3b8b-375b-4025-8714-5e13549119fb';
const pin = {asset_id,version:7,sha256:'a'.repeat(64)};
const source = {task,approval,pin};

describe('Pinned visual documents', () => {
  it('routes immutable approval pages through private folders with one unambiguous scope', () => {
    expect(approvalUpload(pin)).toBe(false);
    const uploaded = {...pin,asset_id:asset_id.replace('-4025-','-8025-'),version:1};
    expect(approvalUpload(uploaded)).toBe(true);
    const params = new URL(previewLink({...source,pin:uploaded}),'https://example.test').searchParams;
    expect(previewSource(params)).toEqual({...source,pin:uploaded});
    params.set('version','2');
    expect(previewSource(params)).toBeNull();
    params.set('version','1');
    params.delete('approval_id');
    expect(previewSource(params)).toBeNull();
    const file = {id:uploaded.asset_id,version:1,name:'test.html',sha256:pin.sha256};
    expect(matchesPin({file,content:'é'.repeat(8192)},uploaded)).toBe(true);
    expect(matchesPin({file,content:'é'.repeat(8192)+'x'},uploaded)).toBe(false);
    expect(approvalFolderLink({approval})).toBe('/artifacts?approval_folder='+approval);
    expect(approvalFolderParams({approval}).toString()).toBe('approval_folder='+approval);
    for (const query of [{approval,page:1},{project:'project:test',page:3},{task,page:1},{page:1}]) {
      const url = new URL(approvalFolderLink(query),'https://example.test');
      expect(approvalFolderQuery(url.searchParams)).toEqual(query);
    }
    for (const invalid of ['?approval_folder=all&task_id=a&project_id=b','?approval_folder=all&file_id='+asset_id,
      '?approval_folder=all&project_id=../tmp','?approval_folder=all&task_id=','?approval_folder=all&page=0',
      '?approval_folder='+approval+'&task_id='+task,'?approval_folder='+approval+'&approval_folder=all',
      '?approval_folder=unknown','?project_id=p','?approval_folder=all&url=https://example.org/']) {
      expect(approvalFolderQuery(new URLSearchParams(invalid))).toBeNull();
    }
  });

  it('builds read-only web and API links with the same exact task, approval and revision', () => {
    const url = new URL(previewLink(source),'https://example.test');
    expect(url.pathname).toBe('/artifacts');
    expect(previewSource(url.searchParams)).toEqual(source);
    expect(previewLink(source,true)).toBe('/api/v1/artifacts/tasks/' + task + '/' + asset_id +
      '?version=7&sha256=' + pin.sha256 + '&approval_id=' + approval);
    expect(previewSource(new URLSearchParams('task_id=task&file_id=' + asset_id))).toBeUndefined();
  });

  it('rejects incomplete or ambiguous links without falling back to the newest version', () => {
    const query = previewLink(source).split('?')[1];
    for (const name of ['version','sha256','approval_id','task_id','file_id']) {
      const pair = new URLSearchParams(query);
      pair.append(name,pair.get(name)!);
      expect(previewSource(pair)).toBeNull();
      if (name !== 'approval_id') {
        pair.delete(name);
        expect(previewSource(pair)).toBeNull();
      }
    }
    for (const [name,value] of [
      ['version','-2'],['version','1025'],['version','1.5'],['version','01'],['version','7e0'],
      ['sha256','A'.repeat(64)],['sha256','bad'],['approval_id',''],['approval_id','other'],
      ['task_id','..'],['task_id','path/to/file'],['file_id','../../'],['url','https://example.test/'],
    ]) {
      const params = new URLSearchParams(query);
      params.set(name,value);
      expect(previewSource(params)).toBeNull();
    }
  });

  it('opens all saved examples without interpreting JSON strings as markup', () => {
    for (const [file,layout] of [['coverage','table'],['activity','timeline'],['scopes','board']]) {
      const name = 'rules-' + file + '.json';
      const content = readFileSync('docs/examples/' + name,'utf8');
      const sha256 = createHash('sha256').update(content).digest('hex');
      const doc = {file:{name,id:asset_id,version:7,sha256},content};
      expect(parseDemo(doc,{...pin,sha256})?.views[0].layout).toBe(layout);
      expect(visualFor(name,content)).toEqual({kind:'demo',page:JSON.parse(content)});
      expect(visualFor(name,content.replace('"sample": true','"sample": false'))).toBeNull();
      expect(visualFor(name,content.replace('"sample": true','"sample": true, "html": "<div>"'))).toBeNull();
      expect(visualFor('notes.txt',content)).toBeNull();
    }
  });

  it('only opens HTML for an explicit HTML file with bounded content', () => {
    const html = '<details><summary>More</summary>Demo</details>';
    const doc = {file:{name:'design.HTML',id:asset_id,version:7,sha256:pin.sha256},content:html};
    expect(matchesPin(doc,pin)).toBe(true);
    expect(matchesPin(doc,{...pin,version:2})).toBe(false);
    expect(parseDemo(doc,pin)).toBeNull();
    expect(visualFor(doc.file.name,html)).toEqual({kind:'html',html});
    for (const name of ['design.html.txt','notes.md','data.json','x.svg','file']) expect(visualFor(name,html)).toBeNull();
    expect(visualFor('large.html','雪'.repeat(22_000))).toBeNull();
    expect(visualFor('empty.html','\n\t')).toBeNull();
  });
});
