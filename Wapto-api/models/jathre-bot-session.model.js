import mongoose from 'mongoose';

const jathreBotSessionSchema = new mongoose.Schema({
  session_key: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  user_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  whatsapp_phone_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WhatsappPhoneNumber',
    required: true
  },
  visitor_phone: {
    type: String,
    required: true,
    index: true
  },
  contact_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Contact',
    default: null
  },
  language: {
    type: String,
    enum: ['en', 'kn', null],
    default: null
  },
  step: {
    type: String,
    default: 'idle',
    index: true
  },
  flow_type: {
    type: String,
    default: ''
  },
  draft_data: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  invalid_attempts: {
    type: Number,
    default: 0
  },
  human_handover_active: {
    type: Boolean,
    default: false
  },
  last_ticket_id: {
    type: String,
    default: ''
  },
  last_message_at: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'jathre_bot_sessions'
});

export default mongoose.model('JathreBotSession', jathreBotSessionSchema);
