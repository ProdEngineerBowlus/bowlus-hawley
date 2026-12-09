import test from 'node:test';
import assert from 'node:assert/strict';
import { taskAttachmentsFromStorage, createAttachmentUrlProvider } from '../attachment-storage.js';

test('missing task catalog fails before project creation, including tasks with stale empty data', async () => {
  await assert.rejects(taskAttachmentsFromStorage({query:async()=>({rows:[]})}, [{task_record_id:'rec1',attachment_files_json:[]}]), /incomplete/);
});
test('explicit empty entries are valid, verified files preserve stable references', async () => {
  const file={bucket:'bucket',key:'airtable/attachments/id/hash',sha256:'hash',verified:true};
  const result=await taskAttachmentsFromStorage({query:async()=>({rows:[{task_record_id:'one',attachment_files:[]},{task_record_id:'two',attachment_files:[file]}]})},[{task_record_id:'one'},{task_record_id:'two'}]);
  assert.deepEqual(result.get('one'),[]);assert.deepEqual(result.get('two'),[file]);
});
test('unverified objects fail closed', async () => {
  await assert.rejects(taskAttachmentsFromStorage({query:async()=>({rows:[{task_record_id:'one',attachment_files:[{bucket:'bucket',key:'key'}]}]})},[{task_record_id:'one'}]), /Unverified/);
});
test('URL provider rejects unconfigured storage and foreign buckets', async () => {
  await assert.rejects(createAttachmentUrlProvider({})({}), /not configured/);
  const provider=createAttachmentUrlProvider({HAWLEY_SPACES_ACCESS_KEY:'test',HAWLEY_SPACES_SECRET_KEY:'test',HAWLEY_SPACES_BUCKET:'allowed',HAWLEY_SPACES_REGION:'sfo3'});
  await assert.rejects(provider({bucket:'other',key:'airtable/attachments/id/hash'}), /outside/);
});

test('uploads need the write key, are stored under hawley/attachments/<sha256>/<name> and verified', async () => {
  const { storeUploadedAttachment, uploadsConfigured, safeFilename } = await import('../attachment-storage.js');
  const env = { HAWLEY_SPACES_WRITE_ACCESS_KEY: 'w', HAWLEY_SPACES_WRITE_SECRET_KEY: 'w', HAWLEY_SPACES_BUCKET: 'bucket', HAWLEY_SPACES_REGION: 'sfo3' };
  assert.equal(uploadsConfigured({ HAWLEY_SPACES_ACCESS_KEY: 'r', HAWLEY_SPACES_SECRET_KEY: 'r', HAWLEY_SPACES_BUCKET: 'b', HAWLEY_SPACES_REGION: 'sfo3' }), false, 'the read key alone is not enough');
  await assert.rejects(storeUploadedAttachment({ body: Buffer.from('x'), filename: 'a.pdf' }, {}), /not set up/);
  const sent = [];
  const client = { send: async command => { sent.push(command); return command.constructor.name === 'HeadObjectCommand' ? { ContentLength: 11 } : {}; } };
  const file = await storeUploadedAttachment({ body: Buffer.from('hello world'), filename: 'C:/fakepath/Bracket drawing.pdf', contentType: 'application/pdf' }, env, client);
  assert.equal(file.sha256, 'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9');
  assert.deepEqual({ ...file, sha256: undefined }, { id: 'hawley-b94d27b9934d3e08', key: `hawley/attachments/${file.sha256}/Bracket drawing.pdf`, size: 11, type: 'application/pdf', bucket: 'bucket', sha256: undefined, filename: 'Bracket drawing.pdf', verified: true });
  assert.deepEqual(sent.map(c => c.constructor.name), ['PutObjectCommand', 'HeadObjectCommand']);
  await assert.rejects(storeUploadedAttachment({ body: Buffer.from('hello world'), filename: 'a' }, env, { send: async () => ({ ContentLength: 3 }) }), /did not match/);
  await assert.rejects(storeUploadedAttachment({ body: Buffer.alloc(0), filename: 'a' }, env, client), /empty/);
  assert.equal(safeFilename('../..'), 'file');
  assert.equal(safeFilename('a<b>:c?.dxf'), 'abc.dxf');
});

test('download URLs allow uploaded files as well as the Airtable copies, and nothing else', async () => {
  const provider = createAttachmentUrlProvider({ HAWLEY_SPACES_ACCESS_KEY: 'test', HAWLEY_SPACES_SECRET_KEY: 'test', HAWLEY_SPACES_BUCKET: 'allowed', HAWLEY_SPACES_REGION: 'sfo3' });
  assert.match(await provider({ bucket: 'allowed', key: 'hawley/attachments/abc/file.pdf' }), /^https:\/\/.*hawley\/attachments\/abc\/file\.pdf/);
  await assert.rejects(provider({ bucket: 'allowed', key: 'other/file.pdf' }), /outside/);
});
