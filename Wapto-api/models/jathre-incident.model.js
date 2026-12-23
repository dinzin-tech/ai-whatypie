import mongoose from 'mongoose';

export const JATHRE_CATEGORIES = [
  'SANITATION',
  'DRINKING_WATER',
  'TOILET',
  'CROWD_CONGESTION',
  'ROAD_ACCESS',
  'ELECTRICITY',
  'OTHER',
  'LOST_ITEM',
  'FOUND_ITEM',
  'MISSING_PERSON',
  'MEDICAL',
  'PARKING',
  'GENERAL',
  'VIOLENCE',
  'POLICE_ISSUE',
  'BBMP_ISSUE'
];

export const JATHRE_DEPARTMENTS = ['POLICE', 'BBMP', 'MEDICAL', 'GENERAL'];

export const JATHRE_STATUSES = [
  'NEW',
  'ASSIGNED',
  'IN_PROGRESS',
  'ESCALATED',
  'RESOLVED',
  'UNABLE_TO_RESOLVE',
  'CLOSED'
];

export const JATHRE_PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

const jathreIncidentSchema = new mongoose.Schema({
  ticket_id: {
    type: String,
    required: true,
    unique: true,
    index: true,
    match: /^JSH-\d{8}-\d{4,}$/
  },
  user_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  whatsapp_phone_number_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WhatsappPhoneNumber',
    default: null
  },
  contact_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Contact',
    default: null
  },
  whatsapp_number: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  visitor_name: {
    type: String,
    trim: true,
    default: ''
  },
  language: {
    type: String,
    enum: ['en', 'kn'],
    default: 'en'
  },
  category: {
    type: String,
    enum: JATHRE_CATEGORIES,
    required: true,
    index: true
  },
  department: {
    type: String,
    enum: JATHRE_DEPARTMENTS,
    default: 'GENERAL',
    index: true
  },
  subcategory: {
    type: String,
    trim: true,
    default: ''
  },
  description: {
    type: String,
    required: true,
    trim: true,
    maxlength: 2000
  },
  location_text: {
    type: String,
    trim: true,
    default: '',
    maxlength: 500
  },
  latitude: {
    type: Number,
    default: null,
    min: -90,
    max: 90
  },
  longitude: {
    type: Number,
    default: null,
    min: -180,
    max: 180
  },
  photo_url: {
    type: String,
    trim: true,
    default: null
  },
  priority: {
    type: String,
    enum: JATHRE_PRIORITIES,
    default: 'MEDIUM',
    index: true
  },
  status: {
    type: String,
    enum: JATHRE_STATUSES,
    default: 'NEW',
    index: true
  },
  assigned_team: {
    type: String,
    trim: true,
    default: 'General Support Team',
    index: true
  },
  assigned_volunteer: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'JathreVolunteer',
    default: null,
    index: true
  },
  assigned_user_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  is_immediate_danger: {
    type: Boolean,
    default: false
  },
  is_restricted: {
    type: Boolean,
    default: false,
    index: true
  },
  escalation_level: {
    type: Number,
    default: 0,
    min: 0,
    max: 5
  },
  resolved_at: {
    type: Date,
    default: null
  },
  resolution_notes: {
    type: String,
    trim: true,
    default: '',
    maxlength: 2000
  },
  public_resolution_message: {
    type: String,
    trim: true,
    default: '',
    maxlength: 1000
  },
  internal_notes: [{
    note: { type: String, required: true, trim: true },
    added_by: { type: String, default: 'System' },
    added_by_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    created_at: { type: Date, default: Date.now }
  }],
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  duplicate_hash: {
    type: String,
    index: true,
    default: null
  },
  expires_at: {
    type: Date,
    default: null,
    index: true
  },
  deleted_at: {
    type: Date,
    default: null,
    index: true
  }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'jathre_incidents'
});

jathreIncidentSchema.index({ user_id: 1, status: 1, priority: 1 });
jathreIncidentSchema.index({ user_id: 1, created_at: -1 });
jathreIncidentSchema.index({ user_id: 1, duplicate_hash: 1, created_at: -1 });

export default mongoose.model('JathreIncident', jathreIncidentSchema);
