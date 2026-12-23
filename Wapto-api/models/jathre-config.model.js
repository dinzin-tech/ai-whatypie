import mongoose from 'mongoose';

const jathreConfigSchema = new mongoose.Schema({
  user_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    unique: true,
    index: true
  },
  project_name: {
    type: String,
    default: 'Jathre Sahayaka',
    trim: true
  },
  tagline: {
    type: String,
    default: 'One WhatsApp message. One place to get help.',
    trim: true
  },
  event_name: {
    type: String,
    default: 'Nelamangala Kadlekai Jathre',
    trim: true
  },
  location_label: {
    type: String,
    default: 'Nelamangala, Karnataka, India',
    trim: true
  },
  powered_by: {
    type: String,
    default: 'Powered by WhatyPie | DinZin Technology Solutions Pvt. Ltd.',
    trim: true
  },
  whatsapp_phone_number_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WhatsappPhoneNumber',
    default: null
  },
  configured_whatsapp_number: {
    type: String,
    trim: true,
    default: ''
  },
  connection_tested: {
    type: Boolean,
    default: false
  },
  last_health_check_at: {
    type: Date,
    default: null
  },
  last_health_status: {
    type: String,
    enum: ['unconfigured', 'healthy', 'degraded', 'unavailable'],
    default: 'unconfigured'
  },
  last_health_message: {
    type: String,
    default: 'WhatsApp number not configured yet'
  },
  ai_enabled: {
    type: Boolean,
    default: false
  },
  messaging_mode: {
    type: String,
    enum: ['numbered_text', 'interactive'],
    default: 'numbered_text'
  },
  public_web_url: {
    type: String,
    trim: true,
    default: ''
  },
  retention_days: {
    type: Number,
    default: 7,
    min: 1,
    max: 365
  },
  temporary_event_mode: {
    type: Boolean,
    default: true
  },
  event_duration_days: {
    type: Number,
    default: 2
  },
  emergency_number: {
    type: String,
    default: '112'
  },
  disclaimer_en: {
    type: String,
    default: 'Community volunteer assistance initiative for Nelamangala Kadlekai Jathre. Not an official police, government, medical, or festival organizer service. For emergencies in India, call 112.'
  },
  disclaimer_kn: {
    type: String,
    default: 'ನೆಲಮಂಗಲ ಕಡಲೆಕಾಯಿ ಜಾತ್ರೆಗಾಗಿ ಸ್ವಯಂಸೇವಕ ಸಮುದಾಯದ ಸಹಾಯ ವೇದಿಕೆ. ಇದು ಅಧಿಕೃತ ಪೊಲೀಸ್, ಸರ್ಕಾರಿ ಅಥವಾ ವೈದ್ಯಕೀಯ ಸೇವೆಯಲ್ಲ. ತುರ್ತು ಪರಿಸ್ಥಿತಿಗೆ 112 ಕರೆ ಮಾಡಿ.'
  },
  is_active: {
    type: Boolean,
    default: true
  }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'jathre_configs'
});

const jathreCounterSchema = new mongoose.Schema({
  _id: {
    type: String,
    required: true
  },
  seq: {
    type: Number,
    default: 0
  }
}, {
  collection: 'jathre_counters'
});

export const JathreCounter = mongoose.model('JathreCounter', jathreCounterSchema);
export default mongoose.model('JathreConfig', jathreConfigSchema);
