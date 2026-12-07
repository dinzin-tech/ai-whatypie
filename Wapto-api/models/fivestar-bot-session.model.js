import mongoose from 'mongoose';

const fivestarSessionCartItemSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    image_url: { type: String, default: '' }
  },
  { _id: false }
);

const fivestarBotSessionSchema = new mongoose.Schema(
  {
    session_key: {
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
      ref: 'WhatsappPhoneNumber',
      required: true
    },
    customer_phone: {
      type: String,
      required: true
    },
    step: {
      type: String,
      enum: ['idle', 'awaiting_qty', 'awaiting_addon', 'awaiting_cart_action', 'awaiting_order_type', 'awaiting_name', 'awaiting_confirm'],
      default: 'idle'
    },
    selected_category_id: { type: String, default: '' },
    cat_page: { type: Number, default: 0 },
    item_page: { type: Number, default: 0 },
    pending_item: { type: mongoose.Schema.Types.Mixed, default: null },
    pending_addon: { type: mongoose.Schema.Types.Mixed, default: null },
    pending_qty: { type: Number, default: 1 },
    cart_items: { type: [fivestarSessionCartItemSchema], default: [] },
    order_type: { type: String, enum: ['takeaway', 'dine-in'], default: 'takeaway' },
    customer_name: { type: String, default: '' },
    short_code: { type: String, unique: true, sparse: true },
    last_checkout_token: { type: String, default: '' }
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
  }
);

const FiveStarBotSession = mongoose.model('FiveStarBotSession', fivestarBotSessionSchema);

export default FiveStarBotSession;
