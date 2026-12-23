import mongoose from 'mongoose';

export const JATHRE_LOCATION_CATEGORIES = [
  'police_assistance',
  'medical_help',
  'drinking_water',
  'toilets',
  'lost_found_counter',
  'parking',
  'entry_point',
  'exit_point',
  'helpdesk'
];

const jathreLocationSchema = new mongoose.Schema({
  user_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 160
  },
  name_kn: {
    type: String,
    trim: true,
    default: '',
    maxlength: 200
  },
  category: {
    type: String,
    enum: JATHRE_LOCATION_CATEGORIES,
    required: true,
    index: true
  },
  description: {
    type: String,
    trim: true,
    default: '',
    maxlength: 1000
  },
  description_kn: {
    type: String,
    trim: true,
    default: '',
    maxlength: 1000
  },
  landmark: {
    type: String,
    trim: true,
    default: '',
    maxlength: 300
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
  vehicle_types: [{
    type: String,
    trim: true
  }],
  verified: {
    type: Boolean,
    default: false,
    index: true
  },
  last_updated_by: {
    type: String,
    default: ''
  },
  deleted_at: {
    type: Date,
    default: null
  }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'jathre_locations'
});

jathreLocationSchema.index({ user_id: 1, category: 1, verified: 1 });

export default mongoose.model('JathreLocation', jathreLocationSchema);
