import pkg from 'bullmq';
const { Queue, Worker } = pkg;
import axios from 'axios';
import { createRedisConnection } from './redis-connection.js';
import Contact from '../models/contact.model.js';
import Tag from '../models/tag.model.js';
import CustomField from '../models/custom-field.model.js';
import ImportJob from '../models/import-job.model.js';
import mongoose from 'mongoose';
import csv from 'csv-parser';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readXlsxFile from 'read-excel-file/node';
import { normalizeStoredPhone } from '../utils/phone-normalization.js';

const VALID_CONTACT_STATUSES = new Set(['active', 'inactive', 'lead', 'customer', 'prospect']);

let _redisConnection = null;
let _contactImportQueue = null;
let _contactImportWorker = null;
let _isInitialized = false;
let _redisErrorLogged = false;
let _io = null;

export const setContactImportSocketIo = (io) => {
  _io = io;
};

/**
 * Resolve an uploaded import file path to an existing local filesystem path, downloading
 * remote HTTP(S) URLs to a temporary file when needed and fixing leading `/uploads/...` paths.
 */
export async function resolveImportFilePath(filepath) {
  if (!filepath || typeof filepath !== 'string') {
    throw new Error('Import file path is missing');
  }

  if (/^https?:\/\//i.test(filepath)) {
    const ext = path.extname(filepath.split('?')[0]) || '.bin';
    const tmpFile = path.join(os.tmpdir(), `whatypie-import-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
    const response = await axios.get(filepath, { responseType: 'arraybuffer', timeout: 30000 });
    fs.writeFileSync(tmpFile, Buffer.from(response.data));
    return { localPath: tmpFile, cleanupPaths: [tmpFile] };
  }

  const candidates = [];
  if (fs.existsSync(filepath)) {
    candidates.push(filepath);
  }
  if (filepath.startsWith('/uploads/') || filepath.startsWith('\\uploads\\')) {
    const rel = filepath.replace(/^[/\\]+/, '');
    candidates.push(path.resolve(process.cwd(), rel));
  }
  candidates.push(path.resolve(process.cwd(), filepath));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { localPath: candidate, cleanupPaths: [candidate] };
    }
  }

  throw new Error(`Uploaded import file not found on disk: ${filepath}`);
}

function cleanHeaderKey(key) {
  return String(key || '').replace(/^\uFEFF/, '').trim();
}

function buildNormalizedLookup(row) {
  const cleanedRow = {};
  const lowerMap = new Map();
  for (const [rawKey, value] of Object.entries(row || {})) {
    const key = cleanHeaderKey(rawKey);
    if (!key) continue;
    cleanedRow[key] = value;
    const lower = key.toLowerCase();
    if (!lowerMap.has(lower)) {
      lowerMap.set(lower, value);
    }
  }
  return { cleanedRow, lowerMap };
}

function pickField(lowerMap, candidates) {
  for (const candidate of candidates) {
    if (lowerMap.has(candidate)) {
      const val = lowerMap.get(candidate);
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return val;
      }
    }
  }
  return '';
}

function isRowEmpty(row) {
  if (!row || typeof row !== 'object') return true;
  return Object.values(row).every((v) => v === undefined || v === null || String(v).trim() === '');
}

async function parseCsvFile(localPath) {
  const results = [];
  await new Promise((resolve, reject) => {
    fs.createReadStream(localPath)
      .pipe(csv({
        mapHeaders: ({ header }) => cleanHeaderKey(header),
        mapValues: ({ value }) => (typeof value === 'string' ? value.trim() : value)
      }))
      .on('data', (data) => {
        if (!isRowEmpty(data)) {
          results.push(data);
        }
      })
      .on('end', resolve)
      .on('error', reject);
  });
  return results;
}

function detectFileSignature(localPath) {
  const fd = fs.openSync(localPath, 'r');
  try {
    const buf = Buffer.alloc(8);
    const bytesRead = fs.readSync(fd, buf, 0, 8, 0);
    if (bytesRead === 0) return 'empty';
    // PK\x03\x04 -> OpenXML .xlsx zip archive
    if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
      return 'xlsx_zip';
    }
    // D0 CF 11 E0 -> Legacy OLE2 binary .xls
    if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) {
      return 'ole2_xls';
    }
    return 'text_or_other';
  } finally {
    fs.closeSync(fd);
  }
}

export async function parseContactsFile(localPath, originalFilename = '') {
  const ext = (path.extname(originalFilename || localPath).replace(/^\./, '') || '').toLowerCase();
  const sig = detectFileSignature(localPath);

  if (sig === 'empty') {
    return [];
  }

  if (ext === 'csv' && sig !== 'xlsx_zip' && sig !== 'ole2_xls') {
    return await parseCsvFile(localPath);
  }

  if (sig === 'ole2_xls') {
    throw new Error('Legacy binary .xls format is not supported. Please save the file as .xlsx or .csv and upload again.');
  }

  if (ext === 'xls' && sig === 'text_or_other') {
    // Some exports produce CSV content with a .xls extension
    return await parseCsvFile(localPath);
  }

  if (ext === 'xlsx' || ext === 'xls' || sig === 'xlsx_zip') {
    const rows = await readXlsxFile(localPath);
    if (!Array.isArray(rows) || rows.length === 0) {
      return [];
    }

    const headers = rows[0].map((h) => cleanHeaderKey(h ?? ''));
    const results = [];
    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i];
      if (!Array.isArray(cells)) continue;
      const rowObj = {};
      headers.forEach((header, index) => {
        if (header) {
          rowObj[header] = cells[index];
        }
      });
      if (!isRowEmpty(rowObj)) {
        results.push(rowObj);
      }
    }
    return results;
  }

  throw new Error(`Unsupported file format: ${ext || 'unknown'}`);
}

function normalizeImportPhone(rawPhone) {
  if (rawPhone === undefined || rawPhone === null) return '';
  if (typeof rawPhone === 'number') {
    if (!Number.isFinite(rawPhone)) return '';
    return String(Math.trunc(rawPhone));
  }
  const str = String(rawPhone).trim();
  const normalized = normalizeStoredPhone(str);
  return normalized || str.replace(/[\s\-().+]/g, '');
}

export function extractContactRowFields(row) {
  const { cleanedRow, lowerMap } = buildNormalizedLookup(row);
  const nameRaw = pickField(lowerMap, ['name', 'full name', 'full_name', 'customer name', 'customer_name', 'contact name']);
  const emailRaw = pickField(lowerMap, ['email', 'email address', 'email_address', 'e-mail']);
  const phoneRaw = pickField(lowerMap, ['phone', 'phone number', 'phone_number', 'mobile', 'mobile number', 'mobile_number', 'whatsapp', 'whatsapp number', 'contact']);
  const statusRaw = pickField(lowerMap, ['status']);
  const tagValue = pickField(lowerMap, ['tags', 'tag names', 'tag name', 'tag id', 'tag_id', 'labels']);

  const name = String(nameRaw || '').trim();
  const email = String(emailRaw || '').trim();
  const cleanedPhone = normalizeImportPhone(phoneRaw);
  const statusCandidate = String(statusRaw || '').trim().toLowerCase();
  const status = VALID_CONTACT_STATUSES.has(statusCandidate) ? statusCandidate : 'lead';

  return { cleanedRow, name, email, cleanedPhone, status, tagValue };
}

export async function processContactImportJob(jobData, hooks = {}) {
  const { jobId = `local-${Date.now()}`, io = _io, onProgress = null } = hooks;
  const { userId, notifyUserId, filepath, originalFilename, importJobId } = jobData;
  const socketTargetUserId = notifyUserId || userId;
  let processedCount = 0;
  let errorCount = 0;
  const errors = [];
  let cleanupPaths = [];

  try {
    const resolved = await resolveImportFilePath(filepath);
    const localPath = resolved.localPath;
    cleanupPaths = resolved.cleanupPaths || [];

    const [userTags, userCustomFields, results] = await Promise.all([
      Tag.find({ created_by: userId, deleted_at: null }),
      CustomField.find({ created_by: userId, deleted_at: null }),
      parseContactsFile(localPath, originalFilename)
    ]);

    const tagMap = new Map();
    const tagIdSet = new Set();
    userTags.forEach((tag) => {
      if (tag?.label) {
        tagMap.set(tag.label.toLowerCase().trim(), tag);
      }
      if (tag?._id) {
        tagIdSet.add(tag._id.toString());
      }
    });

    const totalRecords = results.length;

    if (importJobId) {
      await ImportJob.findByIdAndUpdate(importJobId, {
        status: 'processing',
        total_records: totalRecords
      });
    }

    if (io) {
      io.emit('contact-import:started', {
        jobId,
        userId: socketTargetUserId,
        totalRecords,
        originalFilename: originalFilename || '',
        message: 'Contact import running in background'
      });
    }

    for (const row of results) {
      try {
        const { cleanedRow, name, email, cleanedPhone, status, tagValue } = extractContactRowFields(row);

        if (!name || !cleanedPhone) {
          errors.push(`Row missing required fields (Name: ${name}, Phone: ${cleanedPhone})`);
          errorCount++;
          continue;
        }

        if (!/^\d{7,15}$/.test(cleanedPhone)) {
          errors.push(`Invalid phone number: ${cleanedPhone}`);
          errorCount++;
          continue;
        }

        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          errors.push(`Invalid email: ${email}`);
          errorCount++;
          continue;
        }

        const tagIds = [];
        if (tagValue) {
          const tagTokens = String(tagValue).split(',').map((t) => t.trim()).filter(Boolean);
          for (const tagToken of tagTokens) {
            if (mongoose.Types.ObjectId.isValid(tagToken) && tagIdSet.has(tagToken)) {
              tagIds.push(new mongoose.Types.ObjectId(tagToken));
              continue;
            }
            if (mongoose.Types.ObjectId.isValid(tagToken)) {
              const existingById = await Tag.findOne({ _id: tagToken, deleted_at: null }).select('_id label').lean();
              if (existingById) {
                tagIds.push(existingById._id);
                tagIdSet.add(existingById._id.toString());
                continue;
              }
            }
            const lowerTagName = tagToken.toLowerCase();
            if (tagMap.has(lowerTagName)) {
              tagIds.push(tagMap.get(lowerTagName)._id);
            } else {
              try {
                const newTag = await Tag.create({
                  label: tagToken,
                  created_by: userId
                });
                tagMap.set(lowerTagName, newTag);
                tagIdSet.add(newTag._id.toString());
                tagIds.push(newTag._id);
              } catch (tagError) {
                const existingTag = await Tag.findOne({ label: tagToken, created_by: userId, deleted_at: null });
                if (existingTag) {
                  tagMap.set(lowerTagName, existingTag);
                  tagIdSet.add(existingTag._id.toString());
                  tagIds.push(existingTag._id);
                }
              }
            }
          }
        }

        const contactCustomFields = {};
        for (const fieldDef of userCustomFields) {
          const rowKey = Object.keys(cleanedRow).find((key) =>
            key.toLowerCase().trim() === fieldDef.name.toLowerCase().trim() ||
            key.toLowerCase().trim() === fieldDef.label.toLowerCase().trim()
          );

          if (rowKey && cleanedRow[rowKey] !== undefined && cleanedRow[rowKey] !== null && cleanedRow[rowKey] !== '') {
            let value = cleanedRow[rowKey];
            if (fieldDef.type === 'number') {
              value = Number(value);
            } else if (fieldDef.type === 'boolean') {
              value = String(value).toLowerCase() === 'true' || value === 1 || value === '1';
            }
            contactCustomFields[fieldDef.name] = value;
          }
        }

        const phoneCandidates = [...new Set([cleanedPhone, `+${cleanedPhone}`])];
        let existingContact = await Contact.findOne({
          phone_number: { $in: phoneCandidates },
          $or: [{ user_id: userId }, { created_by: userId }]
        });

        const applyUpdates = (doc) => {
          doc.name = name;
          doc.email = email || doc.email;
          doc.deleted_at = null;
          doc.tags = [...new Set([...(doc.tags || []).map((t) => t.toString()), ...tagIds.map((t) => t.toString())])];

          const mergedCustomFields = doc.custom_fields instanceof Map
            ? Object.fromEntries(doc.custom_fields.entries())
            : { ...(doc.custom_fields || {}) };
          for (const [k, v] of Object.entries(contactCustomFields)) {
            mergedCustomFields[k] = v;
          }
          doc.custom_fields = mergedCustomFields;
          doc.markModified?.('custom_fields');

          doc.updated_by = userId;
          doc.status = status;
          if (!doc.user_id) doc.user_id = userId;
          if (!doc.created_by) doc.created_by = userId;
        };

        if (existingContact) {
          applyUpdates(existingContact);
          await existingContact.save();
        } else {
          try {
            await Contact.create({
              phone_number: cleanedPhone,
              name,
              email: email || null,
              tags: tagIds,
              custom_fields: contactCustomFields,
              status,
              source: 'whatsapp',
              user_id: userId,
              created_by: userId,
              updated_by: userId
            });
          } catch (createErr) {
            if (createErr?.code === 11000) {
              existingContact = await Contact.findOne({
                phone_number: { $in: phoneCandidates },
                user_id: userId
              });
              if (existingContact) {
                applyUpdates(existingContact);
                await existingContact.save();
              } else {
                throw createErr;
              }
            } else {
              throw createErr;
            }
          }
        }

        processedCount++;

        if (processedCount % 100 === 0) {
          const percent = totalRecords ? Math.round((processedCount / totalRecords) * 100) : 0;
          if (onProgress) await onProgress(percent);

          if (importJobId) {
            await ImportJob.findByIdAndUpdate(importJobId, {
              processed_count: processedCount,
              error_count: errorCount
            });
          }

          if (io) {
            io.emit('contact-import:progress', {
              jobId,
              userId: socketTargetUserId,
              processedCount,
              errorCount,
              totalRecords,
              percent
            });
          }
        }
      } catch (rowError) {
        console.log('Errors processing', rowError);
        errors.push(`Error processing row: ${rowError.message}`);
        errorCount++;
      }
    }

    if (io && totalRecords) {
      io.emit('contact-import:progress', {
        jobId,
        userId: socketTargetUserId,
        processedCount,
        errorCount,
        totalRecords,
        percent: 100
      });
    }

    const resultPayload = {
      success: true,
      processedCount,
      errorCount,
      error_logs: errors.slice(0, 10),
      errors: errors.slice(0, 10),
      totalRecords
    };

    for (const fileToDelete of cleanupPaths) {
      try {
        if (fileToDelete && fs.existsSync(fileToDelete)) {
          fs.unlinkSync(fileToDelete);
        }
      } catch (cleanupError) {
        console.warn('Could not delete uploaded file:', cleanupError.message);
      }
    }

    if (importJobId) {
      await ImportJob.findByIdAndUpdate(importJobId, {
        status: 'completed',
        processed_count: processedCount,
        error_count: errorCount,
        error_logs: errors.slice(0, 50)
      });
    }

    if (io) {
      io.emit('contact-import:completed', {
        jobId,
        userId: socketTargetUserId,
        ...resultPayload
      });
    }

    return resultPayload;
  } catch (error) {
    if (importJobId) {
      await ImportJob.findByIdAndUpdate(importJobId, {
        status: 'failed',
        error_logs: [error.message]
      });
    }

    throw error;
  }
}

const initializeQueueSystem = () => {
  if (_isInitialized) {
    return { queue: _contactImportQueue, worker: _contactImportWorker, redisConnection: _redisConnection };
  }

  try {
    _redisConnection = createRedisConnection();

    _contactImportQueue = new Queue('contact-import', {
      connection: _redisConnection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        timeout: 600000,
      },
    });

    console.log('Creating contact import worker with Redis connection');
    _contactImportWorker = new Worker(
      'contact-import',
      async (job) => {
        console.log(`=== STARTING CONTACT IMPORT JOB ${job.id} ===`, {
          userId: job.data.userId,
          jobId: job.id,
          timestamp: new Date().toISOString()
        });

        return await processContactImportJob(job.data, {
          jobId: job.id,
          io: _io,
          onProgress: (percent) => job.updateProgress(percent)
        });
      },
      {
        connection: _redisConnection,
        concurrency: 1,
        limiter: {
          max: 1,
          duration: 1000,
        },
      }
    );

    _contactImportWorker.on('completed', (job, result) => {
      console.log(`Contact import job ${job.id} ${result.processedCount} ${result.errorCount} completed`, {
        processedCount: result.processedCount,
        errorCount: result.errorCount
      });
    });

    _contactImportWorker.on('failed', (job, err) => {
      console.error(`Contact import job ${job.id} failed:`, err.message);
      const isFinalAttempt = job && job.attemptsMade >= (job.opts?.attempts || 1);
      if (isFinalAttempt && job.data?.filepath && fs.existsSync(job.data.filepath)) {
        try { fs.unlinkSync(job.data.filepath); } catch (_) {}
      }
      if (_io && job) {
        _io.emit('contact-import:failed', {
          jobId: job.id,
          userId: job.data?.notifyUserId || job.data?.userId,
          error: err.message,
          message: err.message || 'Contact import failed'
        });
      }
    });

    _contactImportWorker.on('progress', (job, progress) => {
      console.log(`Contact import job ${job.id} progress: ${progress}%`);
    });

    _isInitialized = true;
  } catch (error) {
    if (!_redisErrorLogged) {
      console.error('Failed to connect to Redis for contact import:', error.message);
      console.log('Contact import falling back to in-process execution.');
      _redisErrorLogged = true;
    }

    _contactImportQueue = {
      add: async (_name, data, options = {}) => {
        const jobId = options.jobId || `inproc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        setImmediate(() => {
          processContactImportJob(data, { jobId, io: _io }).catch((err) => {
            console.error(`In-process contact import job ${jobId} failed:`, err.message);
            if (_io) {
              _io.emit('contact-import:failed', {
                jobId,
                userId: data?.notifyUserId || data?.userId,
                error: err.message,
                message: err.message || 'Contact import failed'
              });
            }
          });
        });
        return { id: jobId };
      }
    };

    _contactImportWorker = null;
    _redisConnection = null;
    _isInitialized = true;
  }

  return { queue: _contactImportQueue, worker: _contactImportWorker, redisConnection: _redisConnection };
};

export const getContactImportQueue = () => {
  const { queue, worker } = initializeQueueSystem();
  if (worker) {
    console.log('Contact import worker is ready to process jobs');
    console.log('Worker ID:', worker.id);
  }
  return queue;
};

export const getContactImportWorker = () => {
  const { worker } = initializeQueueSystem();
  return worker;
};

export const getRedisConnection = () => {
  const { redisConnection } = initializeQueueSystem();
  return redisConnection;
};

export default {
  getContactImportQueue,
  getContactImportWorker,
  getRedisConnection,
  setContactImportSocketIo,
  resolveImportFilePath,
  parseContactsFile,
  extractContactRowFields,
  processContactImportJob
};
