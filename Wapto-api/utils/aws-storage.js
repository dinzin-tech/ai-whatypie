import {
  S3Client,
  DeleteObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import axios from "axios";
import crypto from "crypto";
import fs from "fs";
import path from "path";

async function getGcsAccessToken() {
  if (process.env.GCS_ACCESS_TOKEN) {
    return process.env.GCS_ACCESS_TOKEN.trim();
  }

  // 1. Check GOOGLE_APPLICATION_CREDENTIALS service account JSON
  const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (keyPath && fs.existsSync(keyPath)) {
    try {
      const sa = JSON.parse(fs.readFileSync(keyPath, "utf8"));
      if (sa.client_email && sa.private_key) {
        const now = Math.floor(Date.now() / 1000);
        const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
        const payload = Buffer.from(JSON.stringify({
          iss: sa.client_email,
          scope: "https://www.googleapis.com/auth/devstorage.full_control",
          aud: sa.token_uri || "https://oauth2.googleapis.com/token",
          iat: now,
          exp: now + 3600
        })).toString("base64url");
        const signer = crypto.createSign("RSA-SHA256");
        signer.update(`${header}.${payload}`);
        const sig = signer.sign(sa.private_key, "base64url");
        const assertion = `${header}.${payload}.${sig}`;
        const tokenRes = await axios.post(
          sa.token_uri || "https://oauth2.googleapis.com/token",
          new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion
          }).toString(),
          { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 5000 }
        );
        if (tokenRes.data?.access_token) return tokenRes.data.access_token;
      }
    } catch (err) {
      console.warn("[GCS] Service account token exchange failed:", err.message);
    }
  }

  // 2. Fallback: GCP Compute Engine VM metadata server
  try {
    const res = await axios.get(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
        timeout: 2000
      }
    );
    if (res.data?.access_token) return res.data.access_token;
  } catch {
    // Not on GCP VM or metadata unavailable
  }

  return null;
}

async function getGcpProjectId() {
  if (process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT) {
    return (process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT).trim();
  }
  const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (keyPath && fs.existsSync(keyPath)) {
    try {
      const sa = JSON.parse(fs.readFileSync(keyPath, "utf8"));
      if (sa.project_id) return sa.project_id;
    } catch {
      // ignore
    }
  }
  try {
    const res = await axios.get(
      "http://metadata.google.internal/computeMetadata/v1/project/project-id",
      { headers: { "Metadata-Flavor": "Google" }, timeout: 2000 }
    );
    if (res.data) return String(res.data).trim();
  } catch {
    // ignore
  }
  return null;
}

class AWSStorage {
  static async fromSettingsOrEnv(overrideConfig = null) {
    if (overrideConfig) {
      return new AWSStorage(overrideConfig);
    }
    const { Setting } = await import("../models/index.js");
    const setting = await Setting.findOne({})
      .select("aws_access_key_id aws_secret_access_key aws_region aws_s3_bucket is_aws_s3_enabled")
      .lean();

    if (setting && setting.is_aws_s3_enabled) {
      return new AWSStorage({
        accessKeyId: setting.aws_access_key_id || process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: setting.aws_secret_access_key || process.env.AWS_SECRET_ACCESS_KEY,
        region: setting.aws_region || process.env.AWS_REGION,
        bucket: setting.aws_s3_bucket || process.env.AWS_S3_BUCKET || process.env.GCS_BUCKET,
        endpoint: process.env.AWS_S3_ENDPOINT || process.env.GCS_ENDPOINT
      });
    }

    return new AWSStorage({
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      region: process.env.AWS_REGION,
      bucket: process.env.AWS_S3_BUCKET || process.env.GCS_BUCKET || process.env.GOOGLE_CLOUD_BUCKET,
      endpoint: process.env.AWS_S3_ENDPOINT || process.env.GCS_ENDPOINT
    });
  }

  static async deleteFile(fileUrl, config = null) {
    if (!fileUrl) return;

    if (fileUrl.startsWith("http")) {
      const aws = await AWSStorage.fromSettingsOrEnv(config);
      if (aws.isConfigured()) {
        await aws.deleteObject(fileUrl);
      }
    } else {
      const absolutePath = path.join(process.cwd(), fileUrl.replace(/^\//, ""));
      if (fs.existsSync(absolutePath)) {
        try {
          fs.unlinkSync(absolutePath);
        } catch (err) {
          console.error(`Error deleting local file ${absolutePath}:`, err);
        }
      }
    }
  }

  constructor(config = {}) {
    const rawRegion = config.region || process.env.AWS_REGION || "auto";
    const gcsBucket =
      config.gcsBucket ||
      process.env.GCS_BUCKET ||
      process.env.GOOGLE_CLOUD_BUCKET ||
      process.env.GOOGLE_STORAGE_BUCKET ||
      null;

    this.config = {
      accessKeyId: config.accessKeyId || process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: config.secretAccessKey || process.env.AWS_SECRET_ACCESS_KEY,
      region: rawRegion && typeof rawRegion === "string" ? rawRegion.split(" ").pop().replace(/[()]/g, "") : "us-east-1",
      bucket: config.bucket || process.env.AWS_S3_BUCKET || gcsBucket,
      endpoint: config.endpoint || process.env.AWS_S3_ENDPOINT || process.env.GCS_ENDPOINT || null,
      gcsBucket
    };

    if (this.config.accessKeyId && this.config.secretAccessKey && this.config.region) {
      const s3Opts = {
        region: this.config.region,
        credentials: {
          accessKeyId: this.config.accessKeyId,
          secretAccessKey: this.config.secretAccessKey
        }
      };
      if (this.config.endpoint) {
        s3Opts.endpoint = this.config.endpoint;
        s3Opts.forcePathStyle = true;
      }
      this.s3Client = new S3Client(s3Opts);
    }
  }

  isGcsNativeMode() {
    return Boolean(!this.s3Client && (this.config.gcsBucket || this.config.bucket));
  }

  isConfigured() {
    return Boolean((this.s3Client && this.config.bucket) || this.config.gcsBucket);
  }

  buildPublicUrl(key) {
    if (this.config.endpoint && this.config.endpoint.includes("storage.googleapis.com")) {
      return `https://storage.googleapis.com/${this.config.bucket}/${key}`;
    }
    if (this.config.endpoint) {
      return `${this.config.endpoint.replace(/\/+$/, "")}/${this.config.bucket}/${key}`;
    }
    if (!this.s3Client && (this.config.gcsBucket || this.config.bucket)) {
      const b = this.config.gcsBucket || this.config.bucket;
      return `https://storage.googleapis.com/${b}/${key}`;
    }
    return `https://${this.config.bucket}.s3.${this.config.region}.amazonaws.com/${key}`;
  }

  async ensureBucketExists() {
    const bucketName = this.config.bucket || this.config.gcsBucket;
    if (!bucketName) {
      return { ok: false, provider: "none", message: "No bucket name configured" };
    }

    if (this.s3Client) {
      try {
        await this.s3Client.send(new HeadBucketCommand({ Bucket: bucketName }));
        return { ok: true, provider: this.config.endpoint ? "s3-compatible" : "s3", bucket: bucketName, created: false };
      } catch (headErr) {
        const statusCode = headErr?.$metadata?.httpStatusCode;
        if (statusCode === 404 || headErr?.name === "NotFound") {
          try {
            await this.s3Client.send(new CreateBucketCommand({ Bucket: bucketName }));
            return { ok: true, provider: this.config.endpoint ? "s3-compatible" : "s3", bucket: bucketName, created: true };
          } catch (createErr) {
            return { ok: false, provider: "s3", bucket: bucketName, message: createErr.message };
          }
        }
        return { ok: false, provider: "s3", bucket: bucketName, message: headErr.message };
      }
    }

    // Native GCS JSON API
    const token = await getGcsAccessToken();
    if (!token) {
      return { ok: false, provider: "gcs", bucket: bucketName, message: "No GCS access token available (metadata/credentials missing)" };
    }
    try {
      await axios.get(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucketName)}`, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 5000
      });
      return { ok: true, provider: "gcs", bucket: bucketName, created: false };
    } catch (err) {
      if (err.response?.status === 404) {
        const projectId = await getGcpProjectId();
        if (!projectId) {
          return { ok: false, provider: "gcs", bucket: bucketName, message: "Bucket not found and GCP project ID unavailable to create it" };
        }
        try {
          await axios.post(
            `https://storage.googleapis.com/storage/v1/b?project=${encodeURIComponent(projectId)}`,
            { name: bucketName, location: "ASIA-SOUTH1", iamConfiguration: { uniformBucketLevelAccess: { enabled: true } } },
            { headers: { Authorization: `Bearer ${token}` }, timeout: 8000 }
          );
          return { ok: true, provider: "gcs", bucket: bucketName, created: true };
        } catch (postErr) {
          return {
            ok: false,
            provider: "gcs",
            bucket: bucketName,
            message: postErr.response?.data?.error?.message || postErr.message
          };
        }
      }
      return { ok: false, provider: "gcs", bucket: bucketName, message: err.response?.data?.error?.message || err.message };
    }
  }

  async uploadFile(file, folder = "uploads", userId = null) {
    if (!this.isConfigured()) {
      throw new Error("Cloud storage bucket is not configured.");
    }

    const fileName = file.filename || `${Date.now()}-${path.basename(file.originalname || "file")}`;
    const userFolder = userId ? `user_${userId}/` : "";
    const key = `${userFolder}${folder}/${fileName}`.replace(/\/+/g, "/").replace(/^\/+/, "");

    let bufferData = null;
    if (file.buffer) {
      bufferData = file.buffer;
    } else if (file.path) {
      bufferData = fs.readFileSync(file.path);
    }

    if (this.s3Client) {
      const body = bufferData || file.stream;
      if (!body) throw new Error("Invalid file object. Must contain path, buffer, or stream.");

      const baseParams = {
        Bucket: this.config.bucket,
        Key: key,
        Body: body,
        ContentType: file.mimetype || "application/octet-stream"
      };

      try {
        const upload = new Upload({
          client: this.s3Client,
          params: { ...baseParams, ACL: "public-read" }
        });
        await upload.done();
        return this.buildPublicUrl(key);
      } catch (aclErr) {
        // Uniform bucket-level access (GCS or S3 with ACLs disabled) rejects ACL: 'public-read'
        if (String(aclErr.message || "").toLowerCase().includes("acl") || aclErr?.Code === "AccessControlListNotSupported") {
          const retryBody = file.path ? fs.createReadStream(file.path) : (bufferData || file.stream);
          const retryUpload = new Upload({
            client: this.s3Client,
            params: { ...baseParams, Body: retryBody }
          });
          await retryUpload.done();
          return this.buildPublicUrl(key);
        }
        console.error("AWS S3 / Bucket Upload Error:", aclErr);
        throw aclErr;
      }
    }

    // Native Google Cloud Storage JSON API upload
    const gcsBucket = this.config.gcsBucket || this.config.bucket;
    const token = await getGcsAccessToken();
    if (!token || !bufferData) {
      throw new Error("GCS token or file buffer unavailable for upload");
    }
    await axios.post(
      `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(gcsBucket)}/o?uploadType=media&name=${encodeURIComponent(key)}`,
      bufferData,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": file.mimetype || "application/octet-stream"
        },
        maxBodyLength: Infinity,
        timeout: 15000
      }
    );
    return `https://storage.googleapis.com/${gcsBucket}/${key}`;
  }

  async deleteObject(fileUrl) {
    if (!this.isConfigured()) return;

    try {
      let key = fileUrl;
      if (fileUrl.startsWith("http")) {
        try {
          const url = new URL(fileUrl);
          let keyName = url.pathname.substring(1);
          keyName = decodeURIComponent(keyName);
          const hostParts = url.hostname.split(".");
          if (
            (hostParts.length > 2 && hostParts[0] !== this.config.bucket && (hostParts.includes("s3") || hostParts.includes("amazonaws"))) ||
            url.hostname === "storage.googleapis.com"
          ) {
            const pathParts = keyName.split("/");
            if (pathParts[0] === this.config.bucket) {
              keyName = pathParts.slice(1).join("/");
            }
          }
          key = keyName;
        } catch {
          // ignore
        }
      }

      if (this.s3Client) {
        await this.s3Client.send(
          new DeleteObjectCommand({
            Bucket: this.config.bucket,
            Key: key
          })
        );
      } else if (this.config.gcsBucket || this.config.bucket) {
        const token = await getGcsAccessToken();
        const b = this.config.gcsBucket || this.config.bucket;
        if (token) {
          await axios.delete(
            `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(b)}/o/${encodeURIComponent(key)}`,
            { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 }
          );
        }
      }
    } catch (error) {
      console.error("Cloud Storage Delete Error:", error);
    }
  }
}

export const deleteFile = AWSStorage.deleteFile;
export default AWSStorage;
