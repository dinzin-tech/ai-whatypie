import mongoose from 'mongoose';

const abhayaSessionCartItemSchema = new mongoose.Schema(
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

const abhayaVastraBotSessionSchema = new mongoose.Schema(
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
      enum: [
        'idle',
        'awaiting_color',
        'awaiting_size',
        'awaiting_male_size',
        'awaiting_female_size',
        'awaiting_qty',
        'awaiting_addon',
        'awaiting_cart_action',
        'awaiting_name',
        'awaiting_email',
        'awaiting_address',
        'awaiting_city_zip',
        'awaiting_confirm'
      ],
      default: 'idle'
    },
    selected_category_id: { type: String, default: '' },
    cat_page: { type: Number, default: 0 },
    item_page: { type: Number, default: 0 },
    pending_item: { type: mongoose.Schema.Types.Mixed, default: null },
    pending_addon: { type: mongoose.Schema.Types.Mixed, default: null },
    pending_qty: { type: Number, default: 1 },
    cart_items: { type: [abhayaSessionCartItemSchema], default: [] },
    customer_name: { type: String, default: '' },
    customer_email: { type: String, default: '' },
    customer_address: { type: String, default: '' },
    customer_city: { type: String, default: '' },
    customer_state: { type: String, default: '' },
    customer_zip: { type: String, default: '' },
    short_code: { type: String, unique: true, sparse: true },
    last_checkout_token: { type: String, default: '' }
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
  }
);

const AbhayaVastraBotSession = mongoose.model('AbhayaVastraBotSession', abhayaVastraBotSessionSchema);

export default AbhayaVastraBotSession;
