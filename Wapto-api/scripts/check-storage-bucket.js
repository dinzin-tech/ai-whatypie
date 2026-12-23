import 'dotenv/config';
import mongoose from 'mongoose';
import { connectDB, Setting } from '../models/index.js';
import AWSStorage from '../utils/aws-storage.js';
import { parseCliArgs } from './seed-jathre-flow.js';

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  await connectDB();

  try {
    const setting = await Setting.findOne({});
    if (args.bucket && setting) {
      setting.aws_s3_bucket = String(args.bucket).trim();
      setting.is_aws_s3_enabled = true;
      if (args.region) setting.aws_region = String(args.region).trim();
      await setting.save();
    }

    const storage = await AWSStorage.fromSettingsOrEnv();
    console.log('[StorageCheck] Config:', {
      is_aws_s3_enabled: Boolean(setting?.is_aws_s3_enabled),
      bucket: storage.config.bucket || storage.config.gcsBucket || '(none)',
      region: storage.config.region,
      endpoint: storage.config.endpoint || '(default)',
      hasS3Keys: Boolean(storage.config.accessKeyId && storage.config.secretAccessKey),
      gcsNative: storage.isGcsNativeMode(),
      isConfigured: storage.isConfigured()
    });

    if (!storage.isConfigured()) {
      console.warn('[StorageCheck] Cloud bucket not configured. Using local /uploads disk storage (uploads/whatsapp/image).');
      console.warn('To enable GCS or S3 bucket:');
      console.warn('  - For GCS on this GCP VM: set GCS_BUCKET=<your-bucket-name> in Wapto-api/.env');
      console.warn('  - Or for S3 / GCS HMAC: configure AWS/S3 settings in Super Admin or Wapto-api/.env');
      return;
    }

    const ensureRes = await storage.ensureBucketExists();
    console.log('[StorageCheck] Bucket verify/create:', ensureRes);
    if (!ensureRes.ok) {
      process.exitCode = 1;
      return;
    }

    // Smoke test upload
    const testUrl = await storage.uploadFile(
      {
        buffer: Buffer.from(`jathre-bucket-health-${Date.now()}`),
        originalname: 'healthcheck.txt',
        mimetype: 'text/plain'
      },
      'uploads/healthcheck'
    );
    console.log('[StorageCheck] Smoke test upload succeeded:', testUrl);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('[StorageCheck] Failed:', err);
  process.exit(1);
});
