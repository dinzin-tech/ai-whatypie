import mongoose from 'mongoose';

const mediaItemSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['youtube', 'image'], required: true },
    url: { type: String, required: true, trim: true },
    caption: { type: String, default: '', trim: true },
  },
  { _id: false }
);

const marketingBlogSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    excerpt: {
      type: String,
      required: true,
      trim: true,
    },
    content: {
      type: String,
      required: true,
    },
    featured_image: {
      type: String,
      default: null,
      trim: true,
    },
    media: {
      type: [mediaItemSchema],
      default: [],
    },
    status: {
      type: String,
      enum: ['draft', 'published'],
      default: 'draft',
    },
    author_name: {
      type: String,
      default: 'WhatyPie Team',
      trim: true,
    },
    created_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    deleted_at: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    collection: 'marketing_blogs',
  }
);

marketingBlogSchema.index({ status: 1, deleted_at: 1, created_at: -1 });

export default mongoose.model('MarketingBlog', marketingBlogSchema);
