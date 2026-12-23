import mongoose from 'mongoose';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import {
  JathreIncident,
  JathreIncidentLog,
  JathreVolunteer,
  JathreLocation,
  JathreConfig,
  JathreBotSession,
  WhatsappPhoneNumber,
  AutomationFlow,
  User,
  Role,
  Team,
  Permission,
  TeamPermission,
  Workspace,
  WhatsappWaba
} from '../models/index.js';
import { JATHRE_CATEGORIES, JATHRE_DEPARTMENTS, JATHRE_STATUSES, JATHRE_PRIORITIES } from '../models/jathre-incident.model.js';
import { JATHRE_TEAMS, JATHRE_AVAILABILITIES } from '../models/jathre-volunteer.model.js';
import { JATHRE_LOCATION_CATEGORIES } from '../models/jathre-location.model.js';
import jathreTicketService, { buildDepartmentMongoFilter } from '../services/jathre-ticket.service.js';
import jathreConfigService from '../services/jathre-config.service.js';
import jathreBotService from '../services/jathre-bot.service.js';
import unifiedWhatsAppService from '../services/whatsapp/unified-whatsapp.service.js';
import { getWhatsAppMediaUrl } from '../utils/whatsapp-message-handler.js';
import axios from 'axios';
import { buildJathreSahayakaFlow, JATHRE_FLOW_NAME } from '../scripts/seed-jathre-flow.js';
import automationCache from '../utils/automation-cache.js';
import AWSStorage from '../utils/aws-storage.js';

function getWorkspaceOwnerId(req) {
  return req.user?.owner_id || req.user?.id || req.user?._id;
}

function isOwnerOrAdmin(reqUser) {
  return reqUser?.role === 'super_admin' || reqUser?.role === 'user';
}

function validateObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

function resolveEffectiveDepartment(req) {
  const roleKey = String(req.user?.role_key || '').toLowerCase();
  if (roleKey === 'police') return 'POLICE';
  if (roleKey === 'bbmp' || roleKey === 'nagarasabha') return 'BBMP';
  const requested = String(req.query?.department || '').toUpperCase();
  return JATHRE_DEPARTMENTS.includes(requested) ? requested : null;
}

// ---------- DASHBOARD OVERVIEW ----------
export const getDashboardOverview = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const effectiveDept = resolveEffectiveDepartment(req);
    const deptFilter = effectiveDept ? buildDepartmentMongoFilter(effectiveDept) : null;
    const baseMatch = {
      user_id: new mongoose.Types.ObjectId(userId),
      deleted_at: null,
      ...(deptFilter || {})
    };

    const [statusAgg, deptAgg, categoryAgg, criticalCount, activeVolunteers, config, recentCriticalRaw] = await Promise.all([
      JathreIncident.aggregate([
        { $match: baseMatch },
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ]),
      JathreIncident.aggregate([
        { $match: { user_id: new mongoose.Types.ObjectId(userId), deleted_at: null } },
        { $group: { _id: '$department', count: { $sum: 1 } } }
      ]),
      JathreIncident.aggregate([
        { $match: baseMatch },
        { $group: { _id: '$category', count: { $sum: 1 } } }
      ]),
      JathreIncident.countDocuments({
        ...baseMatch,
        priority: 'CRITICAL',
        status: { $nin: ['RESOLVED', 'CLOSED'] }
      }),
      JathreVolunteer.countDocuments({
        user_id: userId,
        active: true,
        deleted_at: null
      }),
      jathreConfigService.ensureConfig(userId),
      JathreIncident.find({
        ...baseMatch,
        $or: [{ priority: 'CRITICAL' }, { status: 'ESCALATED' }, ...(effectiveDept === 'POLICE' ? [{ category: { $in: ['MISSING_PERSON', 'VIOLENCE', 'POLICE_ISSUE'] } }] : [])]
      })
        .sort({ created_at: -1 })
        .limit(12)
        .populate('assigned_volunteer', 'volunteer_id name team availability')
        .lean()
    ]);

    const countsByStatus = statusAgg.reduce((acc, row) => {
      acc[row._id] = row.count;
      return acc;
    }, {});

    const countsByDept = deptAgg.reduce((acc, row) => {
      acc[row._id || 'GENERAL'] = row.count;
      return acc;
    }, {});

    const countsByCat = categoryAgg.reduce((acc, row) => {
      acc[row._id] = row.count;
      return acc;
    }, {});

    const totalReports = Object.values(countsByStatus).reduce((a, b) => a + b, 0);
    const newReports = countsByStatus.NEW || 0;
    const assignedReports = countsByStatus.ASSIGNED || 0;
    const inProgressReports = countsByStatus.IN_PROGRESS || 0;
    const escalatedReports = countsByStatus.ESCALATED || 0;
    const resolvedReports = (countsByStatus.RESOLVED || 0) + (countsByStatus.CLOSED || 0);
    const pendingReports = newReports + assignedReports + inProgressReports + escalatedReports;

    const recentAlerts = recentCriticalRaw
      .filter((inc) => jathreTicketService.canAccessIncident(inc, req.user))
      .map((inc) => jathreTicketService.sanitizeIncidentForUser(inc, req.user));

    return res.status(200).json({
      success: true,
      data: {
        department: effectiveDept || 'ALL',
        stats: {
          total_reports: totalReports,
          new_reports: newReports,
          pending_reports: pendingReports,
          critical_reports: criticalCount,
          assigned_reports: assignedReports,
          in_progress_reports: inProgressReports,
          escalated_reports: escalatedReports,
          resolved_reports: resolvedReports,
          active_volunteers: activeVolunteers,
          police_reports: countsByDept.POLICE || 0,
          bbmp_reports: countsByDept.BBMP || 0,
          medical_reports: countsByDept.MEDICAL || 0,
          general_reports: countsByDept.GENERAL || 0,
          by_category: countsByCat
        },
        recent_alerts: recentAlerts,
        config
      }
    });
  } catch (err) {
    console.error('[Jathre] getDashboardOverview error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load dashboard overview' });
  }
};

// ---------- INCIDENTS ----------
export const listIncidents = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const {
      category,
      priority,
      status,
      search,
      location,
      start_date,
      end_date,
      page = 1,
      limit = 50
    } = req.query;

    const effectiveDept = resolveEffectiveDepartment(req);
    const deptFilter = effectiveDept ? buildDepartmentMongoFilter(effectiveDept) : null;
    const query = { user_id: userId, deleted_at: null, ...(deptFilter || {}) };

    if (category && JATHRE_CATEGORIES.includes(String(category))) {
      query.category = String(category);
    }
    if (priority && JATHRE_PRIORITIES.includes(String(priority))) {
      query.priority = String(priority);
    }
    if (status && JATHRE_STATUSES.includes(String(status))) {
      query.status = String(status);
    }
    if (start_date || end_date) {
      query.created_at = {};
      if (start_date) query.created_at.$gte = new Date(start_date);
      if (end_date) {
        const end = new Date(end_date);
        end.setHours(23, 59, 59, 999);
        query.created_at.$lte = end;
      }
    }
    if (location && String(location).trim()) {
      query.location_text = { $regex: String(location).trim(), $options: 'i' };
    }
    if (search && String(search).trim()) {
      const q = String(search).trim();
      query.$or = [
        { ticket_id: { $regex: q, $options: 'i' } },
        { location_text: { $regex: q, $options: 'i' } },
        { description: { $regex: q, $options: 'i' } }
      ];
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));

    const docs = await JathreIncident.find(query)
      .sort({ created_at: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .populate('assigned_volunteer', 'volunteer_id name team availability phone')
      .lean();

    const filtered = docs
      .filter((doc) => jathreTicketService.canAccessIncident(doc, req.user))
      .map((doc) => jathreTicketService.sanitizeIncidentForUser(doc, req.user));

    const total = await JathreIncident.countDocuments(query);

    return res.status(200).json({
      success: true,
      data: filtered,
      pagination: { page: pageNum, limit: limitNum, total }
    });
  } catch (err) {
    console.error('[Jathre] listIncidents error:', err);
    return res.status(500).json({ success: false, message: 'Failed to list incidents' });
  }
};

export const getIncidentDetail = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const { id } = req.params;
    const query = validateObjectId(id)
      ? { _id: id, user_id: userId, deleted_at: null }
      : { ticket_id: String(id).toUpperCase(), user_id: userId, deleted_at: null };

    const incident = await JathreIncident.findOne(query)
      .populate('assigned_volunteer', 'volunteer_id name team availability phone')
      .lean();

    if (!incident) {
      return res.status(404).json({ success: false, message: 'Incident not found' });
    }

    if (!jathreTicketService.canAccessIncident(incident, req.user)) {
      await jathreTicketService.logAction({
        incidentId: incident._id,
        ticketId: incident.ticket_id,
        action: 'UNAUTHORIZED_ACCESS_DENIED',
        performedBy: req.user?.name || req.user?.email || 'Unauthorized Agent',
        performedById: req.user?.id || null,
        notes: 'Blocked unauthorized access attempt to restricted incident'
      });
      return res.status(403).json({
        success: false,
        message: 'Forbidden: restricted critical/missing-person incident visibility'
      });
    }

    const logs = await JathreIncidentLog.find({ incident_id: incident._id })
      .sort({ timestamp: -1 })
      .lean();

    return res.status(200).json({
      success: true,
      data: {
        incident: jathreTicketService.sanitizeIncidentForUser(incident, req.user),
        logs
      }
    });
  } catch (err) {
    console.error('[Jathre] getIncidentDetail error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch incident detail' });
  }
};

export const createIncidentManual = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const {
      whatsapp_number,
      visitor_name,
      language,
      category,
      subcategory,
      description,
      location_text,
      latitude,
      longitude,
      photo_url,
      is_immediate_danger,
      is_medical_emergency,
      metadata
    } = req.body;

    if (!whatsapp_number || !category || !description) {
      return res.status(400).json({
        success: false,
        message: 'whatsapp_number, category, and description are required'
      });
    }
    if (!JATHRE_CATEGORIES.includes(category)) {
      return res.status(400).json({ success: false, message: 'Invalid incident category' });
    }

    const config = await jathreConfigService.ensureConfig(userId);
    const result = await jathreTicketService.createIncident({
      userId,
      whatsappPhoneNumberId: config.whatsapp_phone_number_id || null,
      whatsappNumber: whatsapp_number,
      visitorName: visitor_name || '',
      language: language === 'kn' ? 'kn' : 'en',
      category,
      subcategory: subcategory || '',
      description,
      locationText: location_text || '',
      latitude: latitude !== undefined && latitude !== '' ? Number(latitude) : null,
      longitude: longitude !== undefined && longitude !== '' ? Number(longitude) : null,
      photoUrl: photo_url || null,
      isImmediateDanger: Boolean(is_immediate_danger),
      isMedicalEmergency: Boolean(is_medical_emergency),
      metadata: metadata || {},
      performedBy: req.user?.name || req.user?.email || 'Admin'
    });

    return res.status(result.isDuplicate ? 200 : 201).json({
      success: true,
      is_duplicate: result.isDuplicate,
      ops_alert_required: result.opsAlertRequired,
      data: result.incident
    });
  } catch (err) {
    console.error('[Jathre] createIncidentManual error:', err);
    return res.status(500).json({ success: false, message: err.message || 'Failed to create incident' });
  }
};

export const updateIncident = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const { id } = req.params;
    const {
      status,
      priority,
      department,
      assigned_volunteer_id,
      resolution_notes,
      public_resolution_message,
      internal_note,
      notify_visitor
    } = req.body;

    const existing = await JathreIncident.findOne({ _id: id, user_id: userId, deleted_at: null });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Incident not found' });
    }

    if (!jathreTicketService.canAccessIncident(existing, req.user)) {
      return res.status(403).json({ success: false, message: 'Forbidden: restricted incident' });
    }

    if (status && !JATHRE_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }
    if (priority && !JATHRE_PRIORITIES.includes(priority)) {
      return res.status(400).json({ success: false, message: 'Invalid priority' });
    }
    if (department && !JATHRE_DEPARTMENTS.includes(department)) {
      return res.status(400).json({ success: false, message: 'Invalid department' });
    }

    const performedBy = req.user?.name || req.user?.email || 'Admin';
    const performedById = req.user?.id || null;

    if (department && department !== existing.department) {
      const prevD = existing.department || 'GENERAL';
      existing.department = department;
      await existing.save();
      await jathreTicketService.logAction({
        incidentId: existing._id,
        ticketId: existing.ticket_id,
        action: 'DEPARTMENT_ROUTED',
        previousStatus: existing.status,
        newStatus: existing.status,
        performedBy,
        performedById,
        notes: `Department changed from ${prevD} to ${department}`
      });
    }

    if (priority && priority !== existing.priority) {
      const prevP = existing.priority;
      existing.priority = priority;
      await existing.save();
      await jathreTicketService.logAction({
        incidentId: existing._id,
        ticketId: existing.ticket_id,
        action: 'PRIORITY_UPDATED',
        previousStatus: existing.status,
        newStatus: existing.status,
        performedBy,
        performedById,
        notes: `Priority changed from ${prevP} to ${priority}`
      });
    }

    if (assigned_volunteer_id) {
      await jathreTicketService.assignVolunteer({
        incidentId: existing._id,
        volunteerId: assigned_volunteer_id,
        performedBy,
        performedById
      });
    }

    const updated = await jathreTicketService.updateIncidentStatus({
      incidentId: existing._id,
      newStatus: status || undefined,
      performedBy,
      performedById,
      resolutionNotes: resolution_notes,
      publicResolutionMessage: public_resolution_message,
      internalNote: internal_note
    });

    // If ticket is resolved or closed, release bot handover lock so visitor can use automated menu again
    if (status === 'RESOLVED' || status === 'CLOSED') {
      await JathreBotSession.updateMany(
        { user_id: userId, visitor_phone: existing.whatsapp_number, human_handover_active: true },
        { $set: { human_handover_active: false, step: 'main_menu' } }
      );
    }

    // Optionally send WhatsApp update to visitor when WhatsApp is connected
    if (notify_visitor && existing.whatsapp_phone_number_id && existing.whatsapp_number) {
      const lang = existing.language === 'kn' ? 'kn' : 'en';
      const pubText = updated.public_resolution_message
        ? `\n${updated.public_resolution_message}`
        : '';
      const msgText = lang === 'kn'
        ? `📢 *ಟಿಕೆಟ್ ನವೀಕರಣ (${updated.ticket_id})*\nಸ್ಥಿತಿ: *${updated.status}*${pubText}`
        : `📢 *Ticket Update (${updated.ticket_id})*\nStatus: *${updated.status}*${pubText}`;
      await unifiedWhatsAppService.sendMessage(userId, {
        recipientNumber: existing.whatsapp_number,
        whatsappPhoneNumberId: existing.whatsapp_phone_number_id,
        contactId: existing.contact_id || undefined,
        messageType: 'text',
        messageText: msgText
      }).catch((waErr) => {
        console.warn('[Jathre] Visitor status notification skipped:', waErr.message);
      });
    }

    const populated = await JathreIncident.findById(updated._id)
      .populate('assigned_volunteer', 'volunteer_id name team availability phone')
      .lean();

    return res.status(200).json({
      success: true,
      data: jathreTicketService.sanitizeIncidentForUser(populated, req.user)
    });
  } catch (err) {
    console.error('[Jathre] updateIncident error:', err);
    return res.status(500).json({ success: false, message: err.message || 'Failed to update incident' });
  }
};

// ---------- MAP VIEW (PRIVACY-SAFE) ----------
export const getIncidentMapPoints = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const { category, priority, include_unverified } = req.query;
    const effectiveDept = resolveEffectiveDepartment(req);
    const deptFilter = effectiveDept ? buildDepartmentMongoFilter(effectiveDept) : null;
    const roleKey = String(req.user?.role_key || '').toLowerCase();
    const canSeeRestrictedPins =
      isOwnerOrAdmin(req.user) ||
      ['police', 'operations_manager', 'emergency_liaison', 'community_admin'].includes(roleKey);

    const query = {
      user_id: userId,
      deleted_at: null,
      latitude: { $ne: null },
      longitude: { $ne: null },
      ...(canSeeRestrictedPins ? {} : { category: { $ne: 'MISSING_PERSON' }, is_restricted: false }),
      ...(deptFilter || {})
    };

    if (category && JATHRE_CATEGORIES.includes(String(category))) {
      if (String(category) !== 'MISSING_PERSON' || canSeeRestrictedPins) {
        query.category = String(category);
      }
    }
    if (priority && JATHRE_PRIORITIES.includes(String(priority))) {
      query.priority = String(priority);
    }

    const rawIncidents = await JathreIncident.find(query)
      .select('ticket_id category department subcategory priority status location_text latitude longitude photo_url created_at assigned_team is_restricted')
      .sort({ created_at: -1 })
      .limit(500)
      .lean();

    const incidents = rawIncidents.map((inc) => {
      if (inc.category === 'MISSING_PERSON') {
        return {
          ...inc,
          subcategory: 'Restricted Missing Person Case',
          photo_url: null
        };
      }
      return inc;
    });

    const locQuery = {
      user_id: userId,
      deleted_at: null,
      latitude: { $ne: null },
      longitude: { $ne: null }
    };
    if (!(include_unverified === 'true' && isOwnerOrAdmin(req.user))) {
      locQuery.verified = true;
    }

    const verifiedLocations = await JathreLocation.find(locQuery).lean();

    return res.status(200).json({
      success: true,
      data: {
        incidents,
        verified_locations: verifiedLocations
      }
    });
  } catch (err) {
    console.error('[Jathre] getIncidentMapPoints error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load map points' });
  }
};

// ---------- VOLUNTEERS ----------
export const listVolunteers = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const { team, availability, active } = req.query;
    const query = { user_id: userId, deleted_at: null };
    if (team && JATHRE_TEAMS.includes(String(team))) query.team = String(team);
    if (availability && JATHRE_AVAILABILITIES.includes(String(availability))) query.availability = String(availability);
    if (active !== undefined) query.active = active === 'true';

    const volunteers = await JathreVolunteer.find(query).sort({ team: 1, name: 1 }).lean();
    return res.status(200).json({ success: true, data: volunteers });
  } catch (err) {
    console.error('[Jathre] listVolunteers error:', err);
    return res.status(500).json({ success: false, message: 'Failed to list volunteers' });
  }
};

export const createVolunteer = async (req, res) => {
  try {
    if (!isOwnerOrAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Only admin/owner can manage volunteers' });
    }
    const userId = getWorkspaceOwnerId(req);
    const { name, phone, team, role, availability, active, linked_user_id, notes } = req.body;
    if (!name || !phone || !team) {
      return res.status(400).json({ success: false, message: 'name, phone, and team are required' });
    }
    if (!JATHRE_TEAMS.includes(team)) {
      return res.status(400).json({ success: false, message: 'Invalid team' });
    }

    const count = await JathreVolunteer.countDocuments({ user_id: userId });
    const volunteerId = `VOL-${String(count + 1).padStart(3, '0')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const vol = await JathreVolunteer.create({
      volunteer_id: volunteerId,
      user_id: userId,
      linked_user_id: linked_user_id || null,
      name: String(name).trim(),
      phone: String(phone).trim(),
      team,
      role: role || 'Volunteer',
      availability: JATHRE_AVAILABILITIES.includes(availability) ? availability : 'available',
      active: active !== undefined ? Boolean(active) : true,
      notes: notes || ''
    });

    return res.status(201).json({ success: true, data: vol });
  } catch (err) {
    console.error('[Jathre] createVolunteer error:', err);
    return res.status(500).json({ success: false, message: err.message || 'Failed to add volunteer' });
  }
};

export const updateVolunteer = async (req, res) => {
  try {
    if (!isOwnerOrAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Only admin/owner can update volunteers' });
    }
    const userId = getWorkspaceOwnerId(req);
    const { id } = req.params;
    const updates = {};
    const { name, phone, team, role, availability, active, notes, linked_user_id } = req.body;

    if (name !== undefined) updates.name = String(name).trim();
    if (phone !== undefined) updates.phone = String(phone).trim();
    if (team !== undefined) {
      if (!JATHRE_TEAMS.includes(team)) return res.status(400).json({ success: false, message: 'Invalid team' });
      updates.team = team;
    }
    if (role !== undefined) updates.role = String(role).trim();
    if (availability !== undefined) {
      if (!JATHRE_AVAILABILITIES.includes(availability)) {
        return res.status(400).json({ success: false, message: 'Invalid availability' });
      }
      updates.availability = availability;
    }
    if (active !== undefined) updates.active = Boolean(active);
    if (notes !== undefined) updates.notes = String(notes);
    if (linked_user_id !== undefined) updates.linked_user_id = linked_user_id || null;

    const updated = await JathreVolunteer.findOneAndUpdate(
      { _id: id, user_id: userId, deleted_at: null },
      { $set: updates },
      { returnDocument: 'after' }
    );
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Volunteer not found' });
    }
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    console.error('[Jathre] updateVolunteer error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update volunteer' });
  }
};

// ---------- VERIFIED LOCATIONS & PARKING ----------
export const listLocations = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const { category, verified } = req.query;
    const query = { user_id: userId, deleted_at: null };
    if (category && JATHRE_LOCATION_CATEGORIES.includes(String(category))) query.category = String(category);
    if (verified !== undefined) query.verified = verified === 'true';

    const locations = await JathreLocation.find(query).sort({ category: 1, name: 1 }).lean();
    return res.status(200).json({ success: true, data: locations });
  } catch (err) {
    console.error('[Jathre] listLocations error:', err);
    return res.status(500).json({ success: false, message: 'Failed to list locations' });
  }
};

export const upsertLocation = async (req, res) => {
  try {
    if (!isOwnerOrAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Only admin/owner can manage locations' });
    }
    const userId = getWorkspaceOwnerId(req);
    const { id } = req.params;
    const { name, name_kn, category, description, description_kn, landmark, latitude, longitude, vehicle_types, verified } = req.body;

    if (!name || !category || !JATHRE_LOCATION_CATEGORIES.includes(category)) {
      return res.status(400).json({ success: false, message: 'Valid name and category are required' });
    }

    const payload = {
      user_id: userId,
      name: String(name).trim(),
      name_kn: String(name_kn || '').trim(),
      category,
      description: String(description || '').trim(),
      description_kn: String(description_kn || '').trim(),
      landmark: String(landmark || '').trim(),
      latitude: latitude !== undefined && latitude !== null && latitude !== '' ? Number(latitude) : null,
      longitude: longitude !== undefined && longitude !== null && longitude !== '' ? Number(longitude) : null,
      vehicle_types: Array.isArray(vehicle_types) ? vehicle_types : [],
      verified: Boolean(verified),
      last_updated_by: req.user?.name || req.user?.email || 'Admin'
    };

    const doc = id
      ? await JathreLocation.findOneAndUpdate(
          { _id: id, user_id: userId, deleted_at: null },
          { $set: payload },
          { returnDocument: 'after' }
        )
      : await JathreLocation.create(payload);

    if (!doc) {
      return res.status(404).json({ success: false, message: 'Location not found' });
    }
    return res.status(id ? 200 : 201).json({ success: true, data: doc });
  } catch (err) {
    console.error('[Jathre] upsertLocation error:', err);
    return res.status(500).json({ success: false, message: 'Failed to save location' });
  }
};

export const deleteLocation = async (req, res) => {
  try {
    if (!isOwnerOrAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    const userId = getWorkspaceOwnerId(req);
    await JathreLocation.findOneAndUpdate(
      { _id: req.params.id, user_id: userId },
      { $set: { deleted_at: new Date() } }
    );
    return res.status(200).json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to delete location' });
  }
};

// ---------- ANALYTICS ----------
export const getAnalytics = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const effectiveDept = resolveEffectiveDepartment(req);
    const deptFilter = effectiveDept ? buildDepartmentMongoFilter(effectiveDept) : null;
    const baseMatch = {
      user_id: new mongoose.Types.ObjectId(userId),
      deleted_at: null,
      ...(deptFilter || {})
    };

    const [byCategory, byHour, byLocation, resolvedDocs, volunteers, pendingVsResolved] = await Promise.all([
      JathreIncident.aggregate([
        { $match: baseMatch },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1 } }
      ]),
      JathreIncident.aggregate([
        { $match: baseMatch },
        {
          $group: {
            _id: { $hour: { date: '$created_at', timezone: 'Asia/Kolkata' } },
            count: { $sum: 1 }
          }
        },
        { $sort: { _id: 1 } }
      ]),
      JathreIncident.aggregate([
        { $match: { ...baseMatch, location_text: { $ne: '' } } },
        { $group: { _id: '$location_text', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 }
      ]),
      JathreIncident.find({
        ...baseMatch,
        resolved_at: { $ne: null }
      })
        .select('created_at resolved_at')
        .lean(),
      JathreVolunteer.find({ user_id: userId, deleted_at: null })
        .select('volunteer_id name team availability active assigned_ticket_count')
        .sort({ assigned_ticket_count: -1 })
        .lean(),
      JathreIncident.aggregate([
        { $match: baseMatch },
        {
          $group: {
            _id: {
              $cond: [{ $in: ['$status', ['RESOLVED', 'CLOSED']] }, 'resolved', 'pending']
            },
            count: { $sum: 1 }
          }
        }
      ])
    ]);

    let avgResolutionMinutes = 0;
    if (resolvedDocs.length > 0) {
      const totalMins = resolvedDocs.reduce((sum, doc) => {
        const diffMs = new Date(doc.resolved_at).getTime() - new Date(doc.created_at).getTime();
        return sum + Math.max(0, diffMs / 60000);
      }, 0);
      avgResolutionMinutes = Math.round(totalMins / resolvedDocs.length);
    }

    const pvrMap = pendingVsResolved.reduce((acc, r) => {
      acc[r._id] = r.count;
      return acc;
    }, { pending: 0, resolved: 0 });

    return res.status(200).json({
      success: true,
      data: {
        reports_by_category: byCategory.map((r) => ({ category: r._id, count: r.count })),
        reports_by_hour: byHour.map((r) => ({ hour: `${String(r._id).padStart(2, '0')}:00`, count: r.count })),
        reports_by_location: byLocation.map((r) => ({ location: r._id, count: r.count })),
        avg_resolution_minutes: avgResolutionMinutes,
        resolved_sample_size: resolvedDocs.length,
        pending_vs_resolved: pvrMap,
        volunteer_workload: volunteers
      }
    });
  } catch (err) {
    console.error('[Jathre] getAnalytics error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load analytics' });
  }
};

// ---------- CONFIG, WHATSAPP HEALTH, FLOW ACTIVATION & QR ----------
export const getConfigAndHealth = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const config = await jathreConfigService.ensureConfig(userId);
    const phoneNumbers = await WhatsappPhoneNumber.find({ user_id: userId, deleted_at: null })
      .populate('waba_id', 'name provider connection_status webhook_subscription_status')
      .lean();
    const health = await jathreConfigService.checkWhatsAppHealth(userId, { probeGraph: false });

    return res.status(200).json({
      success: true,
      data: {
        config,
        health,
        phone_numbers: phoneNumbers
      }
    });
  } catch (err) {
    console.error('[Jathre] getConfigAndHealth error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load configuration' });
  }
};

export const updateConfig = async (req, res) => {
  try {
    if (!isOwnerOrAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    const userId = getWorkspaceOwnerId(req);
    const config = await jathreConfigService.ensureConfig(userId);

    const allowed = [
      'project_name',
      'tagline',
      'event_name',
      'location_label',
      'whatsapp_phone_number_id',
      'configured_whatsapp_number',
      'ai_enabled',
      'messaging_mode',
      'public_web_url',
      'retention_days',
      'temporary_event_mode',
      'event_duration_days',
      'emergency_number',
      'disclaimer_en',
      'disclaimer_kn',
      'is_active'
    ];

    for (const field of allowed) {
      if (req.body[field] !== undefined) {
        config[field] = req.body[field] === '' && field === 'whatsapp_phone_number_id' ? null : req.body[field];
      }
    }

    let boundPhoneDoc = null;
    if (config.whatsapp_phone_number_id) {
      boundPhoneDoc = await WhatsappPhoneNumber.findOne({
        _id: config.whatsapp_phone_number_id,
        user_id: userId,
        deleted_at: null
      }).lean();

      if (!boundPhoneDoc) {
        return res.status(404).json({ success: false, message: 'Selected WhatsApp phone number not found' });
      }
      if (!config.configured_whatsapp_number && boundPhoneDoc.display_phone_number) {
        config.configured_whatsapp_number = boundPhoneDoc.display_phone_number;
      }

      // Auto-sync WhatyPie AutomationFlow for visual flow builder & webhook routing
      const flowPayload = buildJathreSahayakaFlow(boundPhoneDoc);
      const savedFlow = await AutomationFlow.findOneAndUpdate(
        { user_id: userId, name: JATHRE_FLOW_NAME },
        { $set: flowPayload },
        { upsert: true, returnDocument: 'after' }
      ).lean();
      automationCache.clearUserCache(String(userId));
      if (savedFlow?._id) {
        automationCache.setFlow(savedFlow._id.toString(), savedFlow);
      }
    }

    await config.save();
    const health = await jathreConfigService.checkWhatsAppHealth(userId, { probeGraph: false });

    return res.status(200).json({
      success: true,
      data: { config, health }
    });
  } catch (err) {
    console.error('[Jathre] updateConfig error:', err);
    return res.status(500).json({ success: false, message: err.message || 'Failed to update config' });
  }
};

export const runHealthCheck = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const health = await jathreConfigService.checkWhatsAppHealth(userId, { probeGraph: true });
    return res.status(200).json({ success: true, data: health });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Health check failed' });
  }
};

export const getQrOnboarding = async (req, res) => {
  try {
    const userId = getWorkspaceOwnerId(req);
    const payload = await jathreConfigService.generateVisitorQrPayload(userId);
    return res.status(200).json({ success: true, data: payload });
  } catch (err) {
    console.error('[Jathre] getQrOnboarding error:', err);
    return res.status(500).json({ success: false, message: 'Failed to generate QR onboarding payload' });
  }
};

export const testBotTurn = async (req, res) => {
  try {
    if (!isOwnerOrAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    const userId = getWorkspaceOwnerId(req);
    const { sender_number, message, interactive_id } = req.body;
    if (!sender_number || (!message && !interactive_id)) {
      return res.status(400).json({ success: false, message: 'sender_number and message or interactive_id are required' });
    }
    const config = await jathreConfigService.ensureConfig(userId);
    if (!config.whatsapp_phone_number_id) {
      return res.status(400).json({ success: false, message: 'WhatsApp phone number is not configured yet' });
    }
    const result = await jathreBotService.handleTurn({
      event_type: 'message_received',
      message: message || '',
      interactive_id: interactive_id || null,
      senderNumber: sender_number,
      recipientNumber: config.configured_whatsapp_number || '',
      userId: String(userId),
      whatsappPhoneNumberId: String(config.whatsapp_phone_number_id)
    });
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Bot turn failed' });
  }
};

export const purgeExpiredData = async (req, res) => {
  try {
    if (!isOwnerOrAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    const userId = getWorkspaceOwnerId(req);
    const now = new Date();
    const expiredIncidents = await JathreIncident.find({
      user_id: userId,
      expires_at: { $lte: now }
    }).select('_id').lean();
    const expiredIds = expiredIncidents.map((d) => d._id);

    let deletedIncidents = 0;
    if (expiredIds.length > 0) {
      await JathreIncidentLog.deleteMany({ incident_id: { $in: expiredIds } });
      const delRes = await JathreIncident.deleteMany({ _id: { $in: expiredIds } });
      deletedIncidents = delRes.deletedCount || 0;
    }

    const sessionCutoff = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const delSessions = await JathreBotSession.deleteMany({
      user_id: userId,
      last_message_at: { $lt: sessionCutoff }
    });

    return res.status(200).json({
      success: true,
      data: {
        deleted_incidents: deletedIncidents,
        deleted_sessions: delSessions.deletedCount || 0
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Retention cleanup failed' });
  }
};

// ---------- STORAGE BUCKET HEALTH & VERIFY ----------
export const checkStorageBucket = async (req, res) => {
  try {
    if (!isOwnerOrAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    const storage = await AWSStorage.fromSettingsOrEnv();
    if (!storage.isConfigured()) {
      return res.status(200).json({
        success: true,
        data: {
          configured: false,
          mode: 'local_uploads',
          bucket: null,
          message: 'Cloud bucket (GCS / S3) not configured; storing images in local /uploads/whatsapp/image.'
        }
      });
    }

    const ensureRes = await storage.ensureBucketExists();
    if (!ensureRes.ok) {
      return res.status(200).json({
        success: true,
        data: {
          configured: true,
          mode: ensureRes.provider || 'cloud',
          bucket: ensureRes.bucket || storage.config.bucket || storage.config.gcsBucket,
          ok: false,
          created: Boolean(ensureRes.created),
          message: ensureRes.message || 'Bucket verification failed'
        }
      });
    }

    let smokeUrl = null;
    try {
      smokeUrl = await storage.uploadFile(
        {
          buffer: Buffer.from(`jathre-storage-healthcheck-${Date.now()}`),
          originalname: `healthcheck-${Date.now()}.txt`,
          mimetype: 'text/plain'
        },
        'uploads/healthcheck'
      );
      await storage.deleteObject(smokeUrl);
    } catch (uploadErr) {
      return res.status(200).json({
        success: true,
        data: {
          configured: true,
          mode: ensureRes.provider || 'cloud',
          bucket: ensureRes.bucket || storage.config.bucket || storage.config.gcsBucket,
          ok: false,
          created: Boolean(ensureRes.created),
          message: `Bucket exists but write test failed: ${uploadErr.message}`
        }
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        configured: true,
        mode: ensureRes.provider || 'cloud',
        bucket: ensureRes.bucket || storage.config.bucket || storage.config.gcsBucket,
        ok: true,
        created: Boolean(ensureRes.created),
        smoke_tested: true,
        message: `Bucket "${ensureRes.bucket}" verified & write/read test succeeded`
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Storage check failed' });
  }
};

export const proxyIncidentPhoto = async (req, res) => {
  try {
    const mediaId = String(req.params.mediaId || '').trim();
    if (!mediaId) {
      return res.status(400).json({ success: false, message: 'Media ID is required' });
    }
    const ownerId = getWorkspaceOwnerId(req);
    const config = await jathreConfigService.ensureConfig(ownerId);
    let phoneDoc = config?.whatsapp_phone_number_id
      ? await WhatsappPhoneNumber.findById(config.whatsapp_phone_number_id).populate('waba_id').lean()
      : null;
    if (!phoneDoc?.waba_id?.access_token) {
      phoneDoc = await WhatsappPhoneNumber.findOne({ user_id: ownerId, deleted_at: null })
        .sort({ is_active: -1, updatedAt: -1 })
        .populate('waba_id')
        .lean();
    }
    const accessToken = phoneDoc?.waba_id?.access_token;
    if (!accessToken) {
      return res.status(404).json({ success: false, message: 'WABA token unavailable to fetch media' });
    }

    const mediaUrl = await getWhatsAppMediaUrl(mediaId, accessToken);
    const mediaRes = await axios.get(mediaUrl, {
      responseType: 'arraybuffer',
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 15000
    });
    res.setHeader('Content-Type', mediaRes.headers['content-type'] || 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.send(Buffer.from(mediaRes.data));
  } catch (err) {
    console.warn('[Jathre] proxyIncidentPhoto failed:', err.message);
    return res.status(502).json({ success: false, message: 'Failed to load WhatsApp photo' });
  }
};

// ---------- DEPARTMENT & ADMIN ACCESS ACCOUNTS ----------
const DESK_ACCOUNT_ROLES = {
  POLICE: {
    roleKey: 'police',
    teamName: 'Jathre Police Desk',
    perms: ['view.workspace', 'view.dashboard', 'manage.conversations', 'view.contacts', 'view.tags', 'view.unified_whatsapp']
  },
  BBMP: {
    roleKey: 'bbmp',
    teamName: 'Jathre Nagarasabha / BBMP Desk',
    perms: ['view.workspace', 'view.dashboard', 'manage.conversations', 'view.contacts', 'view.tags', 'view.unified_whatsapp']
  },
  VOLUNTEER: {
    roleKey: 'jathre_volunteer',
    teamName: 'Jathre Volunteer (Dashboard + Chat)',
    perms: ['view.workspace', 'manage.conversations', 'view.contacts', 'view.tags', 'view.unified_whatsapp']
  },
  ADMIN: {
    roleKey: 'community_admin',
    teamName: 'Jathre Admin Desk',
    perms: ['view.workspace', 'view.dashboard', 'manage.conversations', 'view.contacts', 'view.tags', 'view.unified_whatsapp']
  }
};

export const listAccessAccounts = async (req, res) => {
  try {
    if (!isOwnerOrAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Only workspace admin can view access accounts' });
    }
    const userId = getWorkspaceOwnerId(req);
    const query = req.user?.role === 'super_admin'
      ? {
          $or: [
            { _id: userId },
            { created_by: userId },
            { role_key: { $in: ['police', 'bbmp', 'nagarasabha', 'jathre_volunteer', 'community_admin'] } }
          ],
          deleted_at: null
        }
      : {
          $or: [{ _id: userId }, { created_by: userId }],
          deleted_at: null
        };
    const users = await User.find(query)
      .select('name email phone role_id role_key status last_login created_at')
      .populate('role_id', 'name')
      .sort({ created_at: -1 })
      .lean();

    const formatted = users.map((u) => ({
      _id: u._id,
      name: u.name,
      email: u.email,
      phone: u.phone || '',
      role: u.role_id?.name || 'user',
      role_key: u.role_key || null,
      desk:
        u.role_key === 'police'
          ? 'POLICE'
          : (u.role_key === 'bbmp' || u.role_key === 'nagarasabha')
          ? 'BBMP'
          : u.role_key === 'jathre_volunteer'
          ? 'VOLUNTEER'
          : 'ADMIN',
      status: u.status,
      last_login: u.last_login
    }));

    return res.status(200).json({ success: true, data: formatted });
  } catch (err) {
    console.error('[Jathre] listAccessAccounts error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load access accounts' });
  }
};

export const upsertAccessAccount = async (req, res) => {
  try {
    if (!isOwnerOrAdmin(req.user)) {
      return res.status(403).json({ success: false, message: 'Only workspace admin can provision access accounts' });
    }
    const ownerId = getWorkspaceOwnerId(req);
    const { name, email, password, phone, desk } = req.body;
    const deskUpper = String(desk || '').toUpperCase();
    const spec = DESK_ACCOUNT_ROLES[deskUpper];
    if (!spec) {
      return res.status(400).json({ success: false, message: 'desk must be POLICE, BBMP, VOLUNTEER, or ADMIN' });
    }
    if (!name || !email) {
      return res.status(400).json({ success: false, message: 'name and email are required' });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    const [agentRole, userRole] = await Promise.all([
      Role.findOne({ name: 'agent', deleted_at: null }).lean(),
      Role.findOne({ name: 'user', deleted_at: null }).lean()
    ]);
    if (!agentRole) {
      return res.status(500).json({ success: false, message: 'agent role not found in database' });
    }

    let user = await User.findOne({ email: normalizedEmail }).populate('role_id', 'name');
    if (user) {
      const existingRoleName = String(user.role_id?.name || '').toLowerCase();
      const isPrimaryAdminAccount =
        !user.deleted_at && (
          String(user._id) === String(ownerId) ||
          existingRoleName === 'super_admin' ||
          (existingRoleName === 'user' && !user.created_by)
        );

      if (isPrimaryAdminAccount && deskUpper !== 'ADMIN') {
        return res.status(400).json({
          success: false,
          message: `Cannot convert admin account (${normalizedEmail}) to ${deskUpper}. Please create a separate email (e.g. volunteer@jathre.local) for volunteer or officer logins.`
        });
      }

      // Allow linking unassigned, soft-deleted, or super_admin reassignments; prevent hijacking another active workspace's user
      const belongsHere =
        Boolean(user.deleted_at) ||
        !user.created_by ||
        req.user?.role === 'super_admin' ||
        String(user._id) === String(ownerId) ||
        String(user.created_by || '') === String(ownerId);
      if (!belongsHere) {
        return res.status(409).json({ success: false, message: 'Email is already registered to another workspace' });
      }
    } else if (!password || String(password).length < 6) {
      return res.status(400).json({ success: false, message: 'Password (min 6 characters) is required for new accounts' });
    }

    let team = null;
    if (deskUpper !== 'ADMIN') {
      team = await Team.findOne({ user_id: ownerId, name: spec.teamName, deleted_at: null });
      if (!team) {
        team = await Team.create({
          user_id: ownerId,
          name: spec.teamName,
          description: `Auto-created for ${spec.teamName}`,
          status: 'active'
        });
      }
      const perms = await Permission.find({
        slug: { $in: spec.perms }
      }).lean();
      for (const perm of perms) {
        await TeamPermission.findOneAndUpdate(
          { team_id: team._id, permission_id: perm._id },
          { $setOnInsert: { team_id: team._id, permission_id: perm._id } },
          { upsert: true }
        );
      }
    }

    let workspace = await Workspace.findOne({ user_id: ownerId, deleted_at: null }).sort({ createdAt: -1 });
    if (!workspace) {
      workspace = await Workspace.create({
        user_id: ownerId,
        created_by: ownerId,
        name: 'Jathre Sahayaka Workspace',
        description: 'Visitor Assistance & Team Inbox Workspace'
      });
    }
    await WhatsappWaba.updateMany(
      { user_id: ownerId, workspace_id: null, deleted_at: null },
      { $set: { workspace_id: workspace._id } }
    ).catch(() => {});

    if (user) {
      const existingRoleName = String(user.role_id?.name || '').toLowerCase();
      user.name = String(name).trim();
      user.role_key = spec.roleKey;
      if (deskUpper === 'ADMIN') {
        user.team_id = null;
        const isPrimarySelfOrSuper =
          !ownerId ||
          String(user._id) === String(ownerId) ||
          existingRoleName === 'super_admin';
        user.created_by = isPrimarySelfOrSuper ? null : ownerId;
        if (existingRoleName !== 'super_admin' && userRole?._id) {
          user.role_id = userRole._id;
        }
      } else {
        user.team_id = team?._id || null;
        user.created_by = ownerId;
        user.role_id = agentRole._id;
      }
      if (phone) user.phone = String(phone).trim();
      if (password && String(password).length >= 6) {
        user.password = await bcrypt.hash(String(password), 10);
      }
      user.status = true;
      user.deleted_at = null;
      user.email_verified = true;
      user.is_verified = true;
      await user.save();
    } else {
      if (!password || String(password).length < 6) {
        return res.status(400).json({ success: false, message: 'Password (min 6 characters) is required for new accounts' });
      }
      const hashedPassword = await bcrypt.hash(String(password), 10);
      user = await User.create({
        name: String(name).trim(),
        email: normalizedEmail,
        password: hashedPassword,
        phone: phone ? String(phone).trim() : null,
        role_id: deskUpper === 'ADMIN' ? (userRole?._id || agentRole._id) : agentRole._id,
        role_key: spec.roleKey,
        team_id: deskUpper === 'ADMIN' ? null : (team?._id || null),
        created_by: ownerId || null,
        email_verified: true,
        is_verified: true,
        status: true
      });
    }

    // For Volunteer portal logins, also ensure a matching Volunteer roster record exists so it appears in Volunteers & assignment lists
    if (deskUpper === 'VOLUNTEER' && user?._id) {
      try {
        const volPhone = (phone && String(phone).trim()) || normalizedEmail;
        const existingVol = await JathreVolunteer.findOne({
          user_id: ownerId,
          deleted_at: null,
          $or: [
            { linked_user_id: user._id },
            ...(phone ? [{ phone: String(phone).trim() }] : [])
          ]
        });
        if (existingVol) {
          existingVol.name = String(name).trim();
          existingVol.linked_user_id = user._id;
          existingVol.active = true;
          await existingVol.save();
        } else {
          const count = await JathreVolunteer.countDocuments({ user_id: ownerId });
          await JathreVolunteer.create({
            volunteer_id: `VOL-${String(count + 1).padStart(3, '0')}`,
            user_id: ownerId,
            linked_user_id: user._id,
            name: String(name).trim(),
            phone: volPhone,
            team: 'General Support Team',
            role: 'Portal Volunteer',
            availability: 'available',
            active: true,
            notes: `Portal login: ${user.email}`
          });
        }
      } catch (volErr) {
        console.warn('[Jathre] Auto-link volunteer roster warning:', volErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: deskUpper === 'ADMIN' ? 'user' : 'agent',
        login_workspace_tab: deskUpper === 'ADMIN' ? 'User' : 'Agent',
        role_key: user.role_key,
        desk: deskUpper,
        team: spec.teamName,
        workspace_name: workspace.name
      }
    });
  } catch (err) {
    console.error('[Jathre] upsertAccessAccount error:', err);
    return res.status(500).json({ success: false, message: err.message || 'Failed to provision access account' });
  }
};
