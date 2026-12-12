import mongoose from 'mongoose';

const marketingLeadSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['booking', 'contact'],
      required: true,
      default: 'booking',
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    phone: {
      type: String,
      default: '',
      trim: true,
    },
    company: {
      type: String,
      default: '',
      trim: true,
    },
    website: {
      type: String,
      default: '',
      trim: true,
    },
    subject: {
      type: String,
      default: '',
      trim: true,
    },
    message: {
      type: String,
      default: '',
      trim: true,
    },
    selected_plan: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['pending', 'contacted', 'scheduled', 'replied', 'archived'],
      default: 'pending',
    },
    admin_notes: {
      type: String,
      default: '',
      trim: true,
    },
    source: {
      type: String,
      default: 'whatypie.in',
      trim: true,
    },
    deleted_at: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    collection: 'marketing_leads',
  }
);

marketingLeadSchema.index({ type: 1, status: 1, deleted_at: 1, created_at: -1 });

export default mongoose.model('MarketingLead', marketingLeadSchema);
