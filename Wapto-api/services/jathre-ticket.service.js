import crypto from 'crypto';
import mongoose from 'mongoose';
import {
  JathreIncident,
  JathreIncidentLog,
  JathreVolunteer,
  JathreConfig,
  JathreCounter,
  ChatAssignment,
  ChatNote,
  Contact,
  Tag,
  ContactTag
} from '../models/index.js';
import { normalizeStoredPhone } from '../utils/phone-normalization.js';

export const POLICE_CATEGORIES = [
  'MISSING_PERSON',
  'LOST_ITEM',
  'FOUND_ITEM',
  'VIOLENCE',
  'POLICE_ISSUE',
  'CROWD_CONGESTION'
];

export const BBMP_CATEGORIES = [
  'SANITATION',
  'DRINKING_WATER',
  'TOILET',
  'ELECTRICITY',
  'ROAD_ACCESS',
  'BBMP_ISSUE'
];

const VIOLENCE_OR_POLICE_RE = /\b(violence|fight|fighting|assault|attack|weapon|knife|theft|stolen|steal|robbery|snatch|harass|harassment|molest|eve.?teas|drunk|brawl|riot|police|crime|danger)\b|ಗಲಾಟೆ|ಹಿಂಸೆ|ಹೊಡೆದಾಟ|ಕಳ್ಳತನ|ಪೊಲೀಸ್|ಕಿರುಕುಳ/i;
const BBMP_TEXT_RE = /\b(garbage|trash|waste|drain|drainage|sewage|water|toilet|sanitation|streetlight|street light|lamp|pothole|road|bbmp|nagarasabha|municipal|cleaning)\b|ಕಸ|ನೀರು|ಶೌಚಾಲಯ|ಬೀದಿ ದೀಪ|ರಸ್ತೆ|ನಗರಸಭೆ/i;

export function resolveDepartment(category, { isImmediateDanger = false, description = '' } = {}) {
  if (POLICE_CATEGORIES.includes(category)) return 'POLICE';
  if (BBMP_CATEGORIES.includes(category)) return 'BBMP';
  if (category === 'MEDICAL') return 'MEDICAL';
  if (isImmediateDanger) return 'POLICE';
  if (description && VIOLENCE_OR_POLICE_RE.test(description)) return 'POLICE';
  if (description && BBMP_TEXT_RE.test(description)) return 'BBMP';
  return 'GENERAL';
}

export function buildDepartmentMongoFilter(department) {
  const dept = String(department || '').toUpperCase();
  if (!['POLICE', 'BBMP', 'MEDICAL', 'GENERAL'].includes(dept)) return null;
  if (dept === 'POLICE') {
    return {
      $or: [
        { department: 'POLICE' },
        { department: { $exists: false }, category: { $in: POLICE_CATEGORIES } }
      ]
    };
  }
  if (dept === 'BBMP') {
    return {
      $or: [
        { department: 'BBMP' },
        { department: { $exists: false }, category: { $in: BBMP_CATEGORIES } }
      ]
    };
  }
  if (dept === 'MEDICAL') {
    return {
      $or: [
        { department: 'MEDICAL' },
        { department: { $exists: false }, category: 'MEDICAL' }
      ]
    };
  }
  return {
    $or: [
      { department: 'GENERAL' },
      { department: { $exists: false }, category: { $in: ['PARKING', 'GENERAL', 'OTHER'] } }
    ]
  };
}

export const TEAM_ASSIGNMENT_MAP = {
  SANITATION: 'Sanitation Team',
  DRINKING_WATER: 'Sanitation Team',
  TOILET: 'Sanitation Team',
  BBMP_ISSUE: 'Nagarasabha / BBMP Team',
  LOST_ITEM: 'Lost & Found Team',
  FOUND_ITEM: 'Lost & Found Team',
  MISSING_PERSON: 'Emergency Response Liaison',
  VIOLENCE: 'Police Liaison',
  POLICE_ISSUE: 'Police Liaison',
  MEDICAL: 'Medical Liaison',
  PARKING: 'General Support Team',
  GENERAL: 'General Support Team',
  CROWD_CONGESTION: 'Police Liaison',
  ROAD_ACCESS: 'Nagarasabha / BBMP Team',
  ELECTRICITY: 'Nagarasabha / BBMP Team',
  OTHER: 'General Support Team'
};

export function resolveAssignedTeam(category, { isImmediateDanger = false, department = null } = {}) {
  if (category === 'MISSING_PERSON') return 'Emergency Response Liaison';
  if (category === 'VIOLENCE' || category === 'POLICE_ISSUE') return 'Police Liaison';
  if (isImmediateDanger && category !== 'MEDICAL') return 'Emergency Response Liaison';
  if (department === 'POLICE' && !['LOST_ITEM', 'FOUND_ITEM', 'MISSING_PERSON'].includes(category)) {
    return 'Police Liaison';
  }
  return TEAM_ASSIGNMENT_MAP[category] || 'General Support Team';
}

export function resolveDefaultPriority(category, { isImmediateDanger = false, isMedicalEmergency = false } = {}) {
  if (category === 'MISSING_PERSON' || category === 'VIOLENCE') return 'CRITICAL';
  if (isMedicalEmergency || isImmediateDanger) return 'CRITICAL';
  if (category === 'MEDICAL' || category === 'CROWD_CONGESTION' || category === 'POLICE_ISSUE') return 'HIGH';
  if ([...BBMP_CATEGORIES, 'LOST_ITEM', 'FOUND_ITEM'].includes(category)) {
    return 'MEDIUM';
  }
  return 'LOW';
}

export function buildDuplicateHash({ whatsappNumber, category, description, locationText }) {
  const norm = [
    normalizeStoredPhone(whatsappNumber) || String(whatsappNumber || '').trim(),
    String(category || '').trim().toUpperCase(),
    String(description || '').trim().toLowerCase().slice(0, 120),
    String(locationText || '').trim().toLowerCase().slice(0, 80)
  ].join('|');
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 24);
}

class JathreTicketService {
  constructor() {
    this.io = null;
  }

  setIO(io) {
    this.io = io;
  }

  emitEvent(eventName, payload) {
    if (this.io) {
      try {
        this.io.emit(eventName, payload);
      } catch (err) {
        console.warn(`[JathreTicketService] Socket emit ${eventName} failed:`, err.message);
      }
    }
  }

  async generateTicketId(date = new Date()) {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    const dateKey = `${yyyy}${mm}${dd}`;
    const counterId = `JSH-${dateKey}`;

    const counter = await JathreCounter.findOneAndUpdate(
      { _id: counterId },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );

    const seqNum = Number(counter?.seq || 1);
    return `JSH-${dateKey}-${String(seqNum).padStart(4, '0')}`;
  }

  async logAction({
    incidentId,
    ticketId,
    action,
    previousStatus = null,
    newStatus = null,
    performedBy = 'System',
    performedById = null,
    notes = '',
    metadata = {}
  }) {
    return JathreIncidentLog.create({
      incident_id: incidentId,
      ticket_id: ticketId,
      action,
      previous_status: previousStatus,
      new_status: newStatus,
      performed_by: performedBy,
      performed_by_id: performedById || null,
      timestamp: new Date(),
      notes,
      metadata
    });
  }

  async pickRoundRobinVolunteer(userId, team, { isEmergency = false } = {}) {
    if (!userId) return { volunteer: null, opsAlertRequired: true };

    const query = {
      user_id: userId,
      team,
      active: true,
      availability: 'available',
      deleted_at: null
    };

    const candidate = await JathreVolunteer.findOne(query)
      .sort({ last_assigned_at: 1, assigned_ticket_count: 1, created_at: 1 });

    if (candidate) {
      return { volunteer: candidate, opsAlertRequired: false };
    }

    // Never assign an emergency to an unavailable volunteer.
    if (isEmergency) {
      return { volunteer: null, opsAlertRequired: true };
    }

    // For non-emergency, fallback to General Support Team ONLY if they are also available & active
    if (team !== 'General Support Team') {
      const generalCandidate = await JathreVolunteer.findOne({
        user_id: userId,
        team: 'General Support Team',
        active: true,
        availability: 'available',
        deleted_at: null
      }).sort({ last_assigned_at: 1, assigned_ticket_count: 1, created_at: 1 });

      if (generalCandidate) {
        return { volunteer: generalCandidate, opsAlertRequired: false, fallbackTeam: 'General Support Team' };
      }
    }

    return { volunteer: null, opsAlertRequired: true };
  }

  async notifyResponders({
    incident,
    userId,
    teams = [],
    reason = ''
  }) {
    const uniqueTeams = [...new Set(teams.filter(Boolean))];
    const responders = await JathreVolunteer.find({
      user_id: userId,
      team: { $in: uniqueTeams },
      active: true,
      deleted_at: null
    })
      .select('volunteer_id name phone team role availability linked_user_id')
      .lean();

    const alertPayload = {
      ticket_id: incident.ticket_id,
      incident_id: incident._id?.toString?.() || incident._id,
      category: incident.category,
      priority: incident.priority,
      status: incident.status,
      assigned_team: incident.assigned_team,
      location_text: incident.location_text,
      notified_teams: uniqueTeams,
      responders_notified: responders.map((r) => ({
        volunteer_id: r.volunteer_id,
        name: r.name,
        team: r.team,
        availability: r.availability
      })),
      reason,
      timestamp: new Date().toISOString()
    };

    await this.logAction({
      incidentId: incident._id,
      ticketId: incident.ticket_id,
      action: 'RESPONDER_NOTIFICATION',
      previousStatus: incident.status,
      newStatus: incident.status,
      performedBy: 'System',
      notes: reason || `Notified teams: ${uniqueTeams.join(', ')}`,
      metadata: alertPayload
    });

    this.emitEvent('jathre:alert', alertPayload);
    return alertPayload;
  }

  async syncTeamInboxHandover({
    userId,
    contactId,
    whatsappPhoneNumberId,
    senderNumber,
    recipientNumber,
    assignedVolunteer = null,
    noteText = '',
    tagName = null
  }) {
    try {
      if (contactId && noteText) {
        await ChatNote.create({
          sender_number: senderNumber || null,
          recipient_number: recipientNumber || null,
          contact_id: contactId,
          whatsapp_phone_number_id: whatsappPhoneNumberId || null,
          note: noteText
        });
      }

      if (contactId && tagName && userId) {
        let tagDoc = await Tag.findOne({ label: tagName, created_by: userId, deleted_at: null });
        if (!tagDoc) {
          tagDoc = await Tag.create({
            label: tagName,
            color: tagName.includes('CRITICAL') ? '#DC2626' : '#16A34A',
            created_by: userId
          });
        }
        await ContactTag.findOneAndUpdate(
          { contact_id: contactId, tag_id: tagDoc._id },
          { $setOnInsert: { contact_id: contactId, tag_id: tagDoc._id } },
          { upsert: true }
        );
      }

      if (whatsappPhoneNumberId && senderNumber && recipientNumber && assignedVolunteer?.linked_user_id) {
        await ChatAssignment.findOneAndUpdate(
          {
            whatsapp_phone_number_id: whatsappPhoneNumberId,
            sender_number: senderNumber,
            receiver_number: recipientNumber
          },
          {
            $set: {
              agent_id: assignedVolunteer.linked_user_id,
              assigned_by: userId,
              status: 'assigned',
              chatbot_id: null,
              chatbot_expires_at: null
            }
          },
          { upsert: true, returnDocument: 'after' }
        );

        if (contactId) {
          await Contact.updateOne(
            { _id: contactId },
            { $set: { assigned_to: assignedVolunteer.linked_user_id } }
          );
        }
      }
    } catch (err) {
      console.warn('[JathreTicketService] Team inbox sync warning:', err.message);
    }
  }

  async createIncident({
    userId,
    whatsappPhoneNumberId = null,
    contactId = null,
    whatsappNumber,
    visitorName = '',
    language = 'en',
    category,
    subcategory = '',
    description,
    locationText = '',
    latitude = null,
    longitude = null,
    photoUrl = null,
    isImmediateDanger = false,
    isMedicalEmergency = false,
    metadata = {},
    skipDuplicateCheck = false,
    performedBy = 'WhatsApp Visitor'
  }) {
    const cleanPhone = normalizeStoredPhone(whatsappNumber) || String(whatsappNumber || '').trim();
    if (!cleanPhone) {
      throw new Error('Visitor WhatsApp number is required');
    }

    const isCritical = category === 'MISSING_PERSON' || Boolean(isImmediateDanger) || Boolean(isMedicalEmergency);
    const duplicateHash = buildDuplicateHash({
      whatsappNumber: cleanPhone,
      category,
      description,
      locationText
    });

    // Prevent accidental duplicate tickets within 10 minutes (except critical escalations)
    if (!skipDuplicateCheck && category !== 'MISSING_PERSON') {
      const tenMinsAgo = new Date(Date.now() - 10 * 60 * 1000);
      const existingDup = await JathreIncident.findOne({
        user_id: userId,
        duplicate_hash: duplicateHash,
        created_at: { $gte: tenMinsAgo },
        status: { $nin: ['RESOLVED', 'CLOSED'] },
        deleted_at: null
      }).lean();

      if (existingDup) {
        return {
          incident: existingDup,
          isDuplicate: true,
          opsAlertRequired: false,
          assignedVolunteer: null
        };
      }
    }

    const cfg = await JathreConfig.findOne({ user_id: userId }).lean();
    const retentionDays = Number(cfg?.retention_days || 7);
    const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000);

    const priority = resolveDefaultPriority(category, { isImmediateDanger, isMedicalEmergency });
    const department = resolveDepartment(category, { isImmediateDanger, description });
    const targetTeam = resolveAssignedTeam(category, { isImmediateDanger, department });
    const isMissingPerson = category === 'MISSING_PERSON';
    const isRestricted = isMissingPerson || priority === 'CRITICAL' || category === 'VIOLENCE';

    const ticketId = await this.generateTicketId();

    const { volunteer, opsAlertRequired, fallbackTeam } = await this.pickRoundRobinVolunteer(userId, targetTeam, {
      isEmergency: isCritical
    });

    const initialStatus = isMissingPerson || priority === 'CRITICAL'
      ? 'ESCALATED'
      : (volunteer ? 'ASSIGNED' : 'NEW');

    const finalTeam = fallbackTeam || targetTeam;

    const incident = await JathreIncident.create({
      ticket_id: ticketId,
      user_id: userId,
      whatsapp_phone_number_id: whatsappPhoneNumberId || null,
      contact_id: contactId || null,
      whatsapp_number: cleanPhone,
      visitor_name: String(visitorName || '').slice(0, 100),
      language: language === 'kn' ? 'kn' : 'en',
      category,
      department,
      subcategory: String(subcategory || '').slice(0, 120),
      description: String(description || 'No description provided').slice(0, 2000),
      location_text: String(locationText || '').slice(0, 500),
      latitude: Number.isFinite(Number(latitude)) && latitude !== null ? Number(latitude) : null,
      longitude: Number.isFinite(Number(longitude)) && longitude !== null ? Number(longitude) : null,
      photo_url: photoUrl || null,
      priority,
      status: initialStatus,
      assigned_team: finalTeam,
      assigned_volunteer: volunteer?._id || null,
      assigned_user_id: volunteer?.linked_user_id || null,
      is_immediate_danger: Boolean(isImmediateDanger),
      is_restricted: isRestricted,
      escalation_level: isMissingPerson ? 3 : (priority === 'CRITICAL' ? 2 : 0),
      metadata: {
        ...metadata,
        ops_alert_no_volunteer: Boolean(opsAlertRequired)
      },
      duplicate_hash: duplicateHash,
      expires_at: expiresAt
    });

    if (volunteer) {
      await JathreVolunteer.updateOne(
        { _id: volunteer._id },
        {
          $inc: { assigned_ticket_count: 1 },
          $set: { last_assigned_at: new Date() }
        }
      );
    }

    await this.logAction({
      incidentId: incident._id,
      ticketId: incident.ticket_id,
      action: 'INCIDENT_CREATED',
      previousStatus: null,
      newStatus: initialStatus,
      performedBy,
      notes: volunteer
        ? `Created with priority ${priority}. Assigned to ${volunteer.name} (${finalTeam}).`
        : `Created with priority ${priority}. Team: ${finalTeam}. No available volunteer found.`,
      metadata: {
        category,
        priority,
        assigned_team: finalTeam,
        assigned_volunteer_id: volunteer?.volunteer_id || null
      }
    });

    if (priority === 'CRITICAL' || isMissingPerson || department === 'POLICE') {
      const notifyTeams = department === 'POLICE'
        ? ['Operations Manager', 'Emergency Response Liaison', 'Police Liaison', finalTeam]
        : ['Operations Manager', 'Emergency Response Liaison', finalTeam];
      await this.notifyResponders({
        incident,
        userId,
        teams: notifyTeams,
        reason: isMissingPerson
          ? 'CRITICAL: Missing Person / Child reported — immediate human escalation'
          : (priority === 'CRITICAL'
            ? `CRITICAL incident (${category}) requires immediate attention`
            : `Police Desk incident (${category}) logged`)
      });
    } else if (opsAlertRequired) {
      await this.notifyResponders({
        incident,
        userId,
        teams: ['Operations Manager'],
        reason: `No available volunteer in ${finalTeam} for ticket ${ticketId}`
      });
    }

    this.emitEvent('jathre:incident_created', {
      ticket_id: incident.ticket_id,
      category: incident.category,
      department: incident.department,
      priority: incident.priority,
      status: incident.status,
      assigned_team: incident.assigned_team,
      is_restricted: incident.is_restricted
    });

    return {
      incident,
      isDuplicate: false,
      opsAlertRequired,
      assignedVolunteer: volunteer
    };
  }

  async updateIncidentStatus({
    incidentId,
    newStatus,
    performedBy = 'Admin',
    performedById = null,
    resolutionNotes = '',
    publicResolutionMessage = '',
    internalNote = ''
  }) {
    const incident = await JathreIncident.findById(incidentId);
    if (!incident || incident.deleted_at) {
      throw new Error('Incident not found');
    }

    const previousStatus = incident.status;
    if (newStatus) {
      incident.status = newStatus;
      if (newStatus === 'RESOLVED' || newStatus === 'CLOSED') {
        incident.resolved_at = incident.resolved_at || new Date();
      }
      if (newStatus === 'ESCALATED') {
        incident.escalation_level = Math.max(incident.escalation_level || 0, 2);
      }
    }

    if (resolutionNotes !== undefined && resolutionNotes !== '') {
      incident.resolution_notes = resolutionNotes;
    }
    if (publicResolutionMessage !== undefined && publicResolutionMessage !== '') {
      incident.public_resolution_message = publicResolutionMessage;
    }
    if (internalNote) {
      incident.internal_notes.push({
        note: internalNote,
        added_by: performedBy,
        added_by_id: performedById || null,
        created_at: new Date()
      });
    }

    await incident.save();

    await this.logAction({
      incidentId: incident._id,
      ticketId: incident.ticket_id,
      action: newStatus && newStatus !== previousStatus ? 'STATUS_UPDATED' : 'NOTE_ADDED',
      previousStatus,
      newStatus: incident.status,
      performedBy,
      performedById,
      notes: internalNote || resolutionNotes || publicResolutionMessage || `Status updated to ${incident.status}`
    });

    this.emitEvent('jathre:incident_updated', {
      ticket_id: incident.ticket_id,
      previous_status: previousStatus,
      status: incident.status,
      priority: incident.priority
    });

    return incident;
  }

  async assignVolunteer({
    incidentId,
    volunteerId,
    performedBy = 'Admin',
    performedById = null
  }) {
    const incident = await JathreIncident.findById(incidentId);
    if (!incident || incident.deleted_at) {
      throw new Error('Incident not found');
    }

    const volunteer = await JathreVolunteer.findOne({
      _id: volunteerId,
      user_id: incident.user_id,
      active: true,
      deleted_at: null
    });

    if (!volunteer) {
      throw new Error('Active volunteer not found');
    }

    if ((incident.priority === 'CRITICAL' || incident.category === 'MISSING_PERSON') && volunteer.availability !== 'available') {
      throw new Error('Cannot assign an emergency/critical incident to an unavailable volunteer');
    }

    const previousStatus = incident.status;
    incident.assigned_volunteer = volunteer._id;
    incident.assigned_team = volunteer.team;
    incident.assigned_user_id = volunteer.linked_user_id || null;
    if (incident.status === 'NEW') {
      incident.status = 'ASSIGNED';
    }
    await incident.save();

    await JathreVolunteer.updateOne(
      { _id: volunteer._id },
      { $inc: { assigned_ticket_count: 1 }, $set: { last_assigned_at: new Date() } }
    );

    await this.logAction({
      incidentId: incident._id,
      ticketId: incident.ticket_id,
      action: 'VOLUNTEER_ASSIGNED',
      previousStatus,
      newStatus: incident.status,
      performedBy,
      performedById,
      notes: `Assigned to ${volunteer.name} (${volunteer.team})`
    });

    return { incident, volunteer };
  }

  canAccessIncident(incident, reqUser) {
    if (!incident) return false;
    const role = reqUser?.role;
    const roleKey = String(reqUser?.role_key || '').toLowerCase();

    // Admin / workspace owner sees all tickets
    if (role === 'super_admin' || role === 'user') return true;

    const dept = incident.department || resolveDepartment(incident.category, {
      isImmediateDanger: incident.is_immediate_danger,
      description: incident.description
    });

    // Department isolation for dedicated Police / BBMP logins
    if (roleKey === 'police') {
      return dept === 'POLICE';
    }
    if (roleKey === 'bbmp' || roleKey === 'nagarasabha') {
      return dept === 'BBMP' && !incident.is_restricted;
    }

    if (!incident.is_restricted) return true;
    const reqUserId = reqUser?.id || reqUser?._id?.toString?.();
    if (incident.assigned_user_id && String(incident.assigned_user_id) === String(reqUserId)) {
      return true;
    }
    if (['operations_manager', 'emergency_liaison', 'community_admin', 'police_liaison'].includes(roleKey)) {
      return true;
    }
    return false;
  }

  sanitizeIncidentForUser(incidentDoc, reqUser) {
    const obj = incidentDoc?.toObject ? incidentDoc.toObject() : { ...incidentDoc };
    const role = reqUser?.role;
    const isAdminOrOwner = role === 'super_admin' || role === 'user';

    if (!isAdminOrOwner) {
      // Data minimization: mask visitor phone for regular volunteers unless assigned
      const reqUserId = reqUser?.id || reqUser?._id?.toString?.();
      const isAssignedUser = obj.assigned_user_id && String(obj.assigned_user_id) === String(reqUserId);
      if (!isAssignedUser && obj.whatsapp_number) {
        const str = String(obj.whatsapp_number);
        obj.whatsapp_number = str.length > 4 ? `${'*'.repeat(str.length - 4)}${str.slice(-4)}` : '****';
      }
    }
    return obj;
  }
}

const jathreTicketService = new JathreTicketService();
export default jathreTicketService;
