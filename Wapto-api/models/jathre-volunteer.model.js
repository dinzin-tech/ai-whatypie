import mongoose from 'mongoose';

export const JATHRE_TEAMS = [
  'Community Admin',
  'Operations Manager',
  'Sanitation Team',
  'Medical Liaison',
  'Lost & Found Team',
  'General Support Team',
  'Emergency Response Liaison',
  'Police Liaison',
  'Nagarasabha / BBMP Team'
];

export const JATHRE_AVAILABILITIES = ['available', 'busy', 'offline'];

const jathreVolunteerSchema = new mongoose.Schema({
  volunteer_id: {
    type: String,
    required: true,
    trim: true
  },
  user_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  linked_user_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 100
  },
  phone: {
    type: String,
    required: true,
    trim: true
  },
  team: {
    type: String,
    enum: JATHRE_TEAMS,
    required: true,
    index: true
  },
  role: {
    type: String,
    trim: true,
    default: 'Volunteer'
  },
  availability: {
    type: String,
    enum: JATHRE_AVAILABILITIES,
    default: 'available',
    index: true
  },
  active: {
    type: Boolean,
    default: true,
    index: true
  },
  assigned_ticket_count: {
    type: Number,
    default: 0,
    min: 0
  },
  last_assigned_at: {
    type: Date,
    default: null
  },
  notes: {
    type: String,
    trim: true,
    default: ''
  },
  deleted_at: {
    type: Date,
    default: null
  }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'jathre_volunteers'
});

jathreVolunteerSchema.index({ user_id: 1, volunteer_id: 1 }, { unique: true });
jathreVolunteerSchema.index({ user_id: 1, team: 1, active: 1, availability: 1 });

export default mongoose.model('JathreVolunteer', jathreVolunteerSchema);
