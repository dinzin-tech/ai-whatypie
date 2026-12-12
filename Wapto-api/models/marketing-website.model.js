import mongoose from 'mongoose';

const revisionSchema = new mongoose.Schema(
  {
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    admin_name: { type: String, default: '' },
    created_at: { type: Date, default: Date.now },
  },
  { _id: true }
);

const marketingWebsiteSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'whatypie-in',
    },
    draft: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    published: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    revisions: {
      type: [revisionSchema],
      default: [],
    },
    updated_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    collection: 'marketing_websites',
  }
);

export default mongoose.model('MarketingWebsite', marketingWebsiteSchema);
