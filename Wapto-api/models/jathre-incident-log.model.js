import mongoose from 'mongoose';

const jathreIncidentLogSchema = new mongoose.Schema({
  incident_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'JathreIncident',
    required: true,
    index: true
  },
  ticket_id: {
    type: String,
    required: true,
    index: true
  },
  action: {
    type: String,
    required: true,
    trim: true
  },
  previous_status: {
    type: String,
    default: null
  },
  new_status: {
    type: String,
    default: null
  },
  performed_by: {
    type: String,
    required: true,
    trim: true
  },
  performed_by_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  timestamp: {
    type: Date,
    default: Date.now,
    index: true
  },
  notes: {
    type: String,
    trim: true,
    default: ''
  },
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  }
}, {
  timestamps: false,
  collection: 'jathre_incident_logs'
});

jathreIncidentLogSchema.index({ incident_id: 1, timestamp: -1 });

export default mongoose.model('JathreIncidentLog', jathreIncidentLogSchema);
