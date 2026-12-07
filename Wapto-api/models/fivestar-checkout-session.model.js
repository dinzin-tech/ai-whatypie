import mongoose from 'mongoose';

const fiveStarCartItemSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    image_url: { type: String, default: '' }
  },
  { _id: false }
);

const fiveStarCheckoutSessionSchema = new mongoose.Schema(
  {
    token: {
      type: String,
      required: true,
      unique: true
    },
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    whatsapp_phone_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WhatsappPhoneNumber'
    },
    customer_phone: {
      type: String,
      required: true
    },
    customer_name: {
      type: String,
      required: true
    },
    order_type: {
      type: String,
      enum: ['takeaway', 'dine-in'],
      default: 'takeaway'
    },
    items: {
      type: [fiveStarCartItemSchema],
      default: []
    },
    subtotal: {
      type: Number,
      required: true,
      min: 0
    },
    total: {
      type: Number,
      required: true,
      min: 0
    },
    status: {
      type: String,
      enum: ['pending_payment', 'paid', 'failed', 'expired'],
      default: 'pending_payment'
    },
    razorpay_order_id: {
      type: String,
      default: ''
    },
    razorpay_payment_id: {
      type: String,
      default: ''
    },
    razorpay_signature: {
      type: String,
      default: ''
    },
    pos_order_number: {
      type: String,
      default: ''
    },
    pos_bill_url: {
      type: String,
      default: ''
    },
    pos_response: {
      type: mongoose.Schema.Types.Mixed
    },
    paid_at: {
      type: Date
    },
    expires_at: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000)
    }
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
  }
);

const FiveStarCheckoutSession = mongoose.model(
  'FiveStarCheckoutSession',
  fiveStarCheckoutSessionSchema
);

export default FiveStarCheckoutSession;
