import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import Contact from '../models/contact.model.js';
import Tag from '../models/tag.model.js';
import CustomField from '../models/custom-field.model.js';
import ImportJob from '../models/import-job.model.js';
import {
  resolveImportFilePath,
  parseContactsFile,
  extractContactRowFields,
  processContactImportJob
} from '../queues/contact-import-queue.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.resolve(__dirname, '..');
const DEMO_XLSX = path.resolve(API_DIR, '../Wapto-frontend/public/assets/files/Demo_contacts.xlsx');

test('resolveImportFilePath resolves leading /uploads/... relative to process.cwd()', async (t) => {
  const uploadsTestDir = path.join(process.cwd(), 'uploads', 'imports');
  fs.mkdirSync(uploadsTestDir, { recursive: true });
  const testFilename = `_test_resolve_${Date.now()}.csv`;
  const absFile = path.join(uploadsTestDir, testFilename);
  fs.writeFileSync(absFile, 'Name,Phone\nAlice,919876543210\n', 'utf8');

  t.after(() => {
    if (fs.existsSync(absFile)) fs.unlinkSync(absFile);
  });

  const resolved = await resolveImportFilePath(`/uploads/imports/${testFilename}`);
  assert.equal(resolved.localPath, absFile);
  assert.ok(fs.existsSync(resolved.localPath));
});

test('parseContactsFile parses UTF-8 BOM CSV with trimmed headers and ignores blank rows', async (t) => {
  const tmpCsv = path.join(os.tmpdir(), `whatypie_bom_${Date.now()}.csv`);
  fs.writeFileSync(
    tmpCsv,
    '\uFEFF Name , Phone Number , Email , Status , Tags \n' +
      'John Doe, +91 98765-43210 , john@example.com , Active ,"VIP, Regular"\n' +
      '   ,   ,   ,   ,   \n',
    'utf8'
  );
  t.after(() => {
    if (fs.existsSync(tmpCsv)) fs.unlinkSync(tmpCsv);
  });

  const rows = await parseContactsFile(tmpCsv, 'contacts.csv');
  assert.equal(rows.length, 1);

  const fields = extractContactRowFields(rows[0]);
  assert.equal(fields.name, 'John Doe');
  assert.equal(fields.cleanedPhone, '919876543210');
  assert.equal(fields.email, 'john@example.com');
  assert.equal(fields.status, 'active');
  assert.equal(fields.tagValue, 'VIP, Regular');
});

test('parseContactsFile parses Demo_contacts.xlsx Excel workbook cleanly', async () => {
  const rows = await parseContactsFile(DEMO_XLSX, 'Demo_contacts.xlsx');
  assert.equal(rows.length, 5);
  const first = extractContactRowFields(rows[0]);
  assert.equal(first.name, 'User 1');
  assert.equal(first.cleanedPhone, '917359240033');
  assert.equal(first.status, 'active');
});

test('parseContactsFile rejects binary OLE2 .xls with clear message while supporting CSV-formatted .xls', async (t) => {
  const binXls = path.join(os.tmpdir(), `whatypie_bin_${Date.now()}.xls`);
  fs.writeFileSync(binXls, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  const csvXls = path.join(os.tmpdir(), `whatypie_csvxls_${Date.now()}.xls`);
  fs.writeFileSync(csvXls, 'Name,Phone\nJane,919988776655\n', 'utf8');

  t.after(() => {
    if (fs.existsSync(binXls)) fs.unlinkSync(binXls);
    if (fs.existsSync(csvXls)) fs.unlinkSync(csvXls);
  });

  await assert.rejects(
    () => parseContactsFile(binXls, 'legacy.xls'),
    /Legacy binary \.xls format is not supported/
  );

  const csvRows = await parseContactsFile(csvXls, 'export.xls');
  assert.equal(csvRows.length, 1);
  assert.equal(extractContactRowFields(csvRows[0]).name, 'Jane');
});

test('processContactImportJob imports CSV & preserves existing Map custom_fields + restores soft-deleted contacts', async (t) => {
  const origTagFind = Tag.find;
  const origTagCreate = Tag.create;
  const origTagFindOne = Tag.findOne;
  const origCustomFieldFind = CustomField.find;
  const origContactFindOne = Contact.findOne;
  const origContactCreate = Contact.create;
  const origImportJobUpdate = ImportJob.findByIdAndUpdate;

  t.after(() => {
    Tag.find = origTagFind;
    Tag.create = origTagCreate;
    Tag.findOne = origTagFindOne;
    CustomField.find = origCustomFieldFind;
    Contact.findOne = origContactFindOne;
    Contact.create = origContactCreate;
    ImportJob.findByIdAndUpdate = origImportJobUpdate;
  });

  const tmpCsv = path.join(os.tmpdir(), `whatypie_job_${Date.now()}.csv`);
  fs.writeFileSync(
    tmpCsv,
    '\uFEFFName,Phone,Email,Status,Tags,City\n' +
      'Existing User,+91 9811111111,existing@example.com,Lead,VIP,Bengaluru\n' +
      'New User,919222222222,new@example.com,Customer,VIP,Mysuru\n' +
      'Bad Row,,bad@example.com,lead,,\n',
    'utf8'
  );
  t.after(() => {
    if (fs.existsSync(tmpCsv)) fs.unlinkSync(tmpCsv);
  });

  Tag.find = async () => [{ _id: '690000000000000000000111', label: 'VIP' }];
  Tag.findOne = async () => null;
  Tag.create = async ({ label }) => ({ _id: '690000000000000000000112', label });
  CustomField.find = async () => [{ name: 'city', label: 'City', type: 'text' }];

  const savedDocs = [];
  const createdDocs = [];
  const existingDoc = {
    _id: 'contact_existing',
    phone_number: '919811111111',
    name: 'Old Name',
    email: null,
    deleted_at: new Date(),
    tags: [],
    custom_fields: new Map([['existing_key', 'keep_me']]),
    markModified() {},
    async save() {
      savedDocs.push(this);
    }
  };

  Contact.findOne = async ({ phone_number }) => {
    if (phone_number?.$in?.includes('919811111111')) return existingDoc;
    return null;
  };
  Contact.create = async (payload) => {
    createdDocs.push(payload);
    return { _id: 'contact_new', ...payload };
  };

  const jobUpdates = [];
  ImportJob.findByIdAndUpdate = async (_id, update) => {
    jobUpdates.push(update);
  };

  const emitted = [];
  const mockIo = {
    emit(event, payload) {
      emitted.push({ event, payload });
    }
  };

  const result = await processContactImportJob(
    {
      userId: 'owner_1',
      notifyUserId: 'agent_1',
      filepath: tmpCsv,
      originalFilename: 'contacts.csv',
      importJobId: 'import_job_1'
    },
    { jobId: 'job_1', io: mockIo }
  );

  assert.equal(result.processedCount, 2);
  assert.equal(result.errorCount, 1);
  assert.equal(result.totalRecords, 3);
  assert.equal(savedDocs.length, 1);
  assert.equal(existingDoc.deleted_at, null);
  assert.equal(existingDoc.custom_fields.existing_key, 'keep_me');
  assert.equal(existingDoc.custom_fields.city, 'Bengaluru');
  assert.equal(createdDocs.length, 1);
  assert.equal(createdDocs[0].phone_number, '919222222222');
  assert.equal(createdDocs[0].status, 'customer');

  const completedEvt = emitted.find((e) => e.event === 'contact-import:completed');
  assert.ok(completedEvt);
  assert.equal(completedEvt.payload.userId, 'agent_1');
  assert.equal(completedEvt.payload.errors.length, 1);
  assert.equal(jobUpdates[jobUpdates.length - 1].status, 'completed');
  assert.equal(fs.existsSync(tmpCsv), false);
});
