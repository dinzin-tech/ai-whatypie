import mongoose from 'mongoose';

const abhayaCheckoutCartItemSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    product_id: { type: String, required: true },
    name: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    color: { type: String, default: '' },
    size: { type: String, default: '' },
    is_combo: { type: Boolean, default: false },
    combo_type: { type: String, default: '' },
    male_size: { type: String, default: '' },
    female_size: { type: String, default: '' },
    image_url: { type: String, default: '' }
  },
  { _id: false }
);

const abhayaVastraCheckoutSessionSchema = new mongoose.Schema(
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
    customer_email: {
      type: String,
      default: ''
    },
    address: {
      type: String,
      required: true
    },
    city: {
      type: String,
      required: true
    },
    state: {
      type: String,
      default: ''
    },
    zip: {
      type: String,
      required: true
    },
    items: {
      type: [abhayaCheckoutCartItemSchema],
      default: []
    },
    subtotal: {
      type: Number,
      required: true,
      min: 0
    },
    discount: {
      type: Number,
      default: 0,
      min: 0
    },
    shipping_charge: {
      type: Number,
      default: 0,
      min: 0
    },
    total: {
      type: Number,
      required: true,
      min: 0
    },
    coupon_code: {
      type: String,
      default: ''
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
    store_order_id: {
      type: String,
      default: ''
    },
    store_order_number: {
      type: String,
      default: ''
    },
    store_tracking_url: {
      type: String,
      default: ''
    },
    store_response: {
      type: mongoose.Schema.Types.Mixed
    },
    paid_at: {
      type: Date
    },
    whatsapp_receipt_sent: {
      type: Boolean,
      default: false
    },
    whatsapp_receipt_sent_at: {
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

const AbhayaVastraCheckoutSession = mongoose.model(
  'AbhayaVastraCheckoutSession',
  abhayaVastraCheckoutSessionSchema
);

export default AbhayaVastraCheckoutSession;
