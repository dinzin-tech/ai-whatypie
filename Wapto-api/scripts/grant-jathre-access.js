import 'dotenv/config';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import {
  connectDB,
  User,
  Role,
  Team,
  Permission,
  TeamPermission,
  WhatsappPhoneNumber,
  WhatsappWaba,
  Workspace
} from '../models/index.js';
import { parseCliArgs } from './seed-jathre-flow.js';

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const email = String(args.email || '').trim().toLowerCase();
  const password = args.password ? String(args.password) : null;
  const desk = String(args.desk || 'admin').toLowerCase();
  const name = args.name ? String(args.name).trim() : null;
  const ownerEmail = args['owner-email'] ? String(args['owner-email']).trim().toLowerCase() : null;

  if (!email) {
    console.error('Usage: node scripts/grant-jathre-access.js --email=<email> [--desk=admin|super_admin|police|bbmp|volunteer] [--password=<pass>] [--name="Full Name"]');
    process.exit(1);
  }

  await connectDB();
  try {
    const roleNameMap = {
      super_admin: 'super_admin',
      admin: 'user',
      police: 'agent',
      bbmp: 'agent',
      volunteer: 'agent'
    };
    const roleKeyMap = {
      super_admin: 'community_admin',
      admin: 'community_admin',
      police: 'police',
      bbmp: 'bbmp',
      volunteer: 'jathre_volunteer'
    };

    const targetRoleName = roleNameMap[desk];
    if (!targetRoleName) {
      throw new Error(`Invalid --desk "${desk}". Use admin, super_admin, police, bbmp, or volunteer.`);
    }

    const roleDoc = await Role.findOne({ name: targetRoleName, deleted_at: null }).lean();
    if (!roleDoc) {
      throw new Error(`Role "${targetRoleName}" not found in DB.`);
    }

    let ownerId = null;
    if (ownerEmail) {
      const ownerUser = await User.findOne({ email: ownerEmail, deleted_at: null }).lean();
      if (!ownerUser) {
        throw new Error(`Owner email "${ownerEmail}" not found in DB.`);
      }
      ownerId = ownerUser._id;
    } else {
      const phoneDoc = await WhatsappPhoneNumber.findOne({ phone_number_id: '772106959316644', deleted_at: null }).lean()
        || await WhatsappPhoneNumber.findOne({ deleted_at: null }).lean();
      const firstWs = await Workspace.findOne({ deleted_at: null }).sort({ createdAt: -1 }).lean();
      ownerId = phoneDoc?.user_id || firstWs?.user_id || null;
    }

    let workspace = null;
    if (ownerId) {
      workspace = await Workspace.findOne({ user_id: ownerId, deleted_at: null }).sort({ createdAt: -1 });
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
    }

    let teamId = null;
    if (targetRoleName === 'agent' && ownerId) {
      const teamName =
        desk === 'police'
          ? 'Jathre Police Desk'
          : desk === 'volunteer'
          ? 'Jathre Volunteer (Dashboard + Chat)'
          : 'Jathre Nagarasabha / BBMP Desk';
      const permSlugs =
        desk === 'volunteer'
          ? ['view.workspace', 'manage.conversations', 'view.contacts', 'view.tags', 'view.unified_whatsapp']
          : ['view.workspace', 'view.dashboard', 'manage.conversations', 'view.contacts', 'view.tags', 'view.unified_whatsapp'];
      let team = await Team.findOne({ user_id: ownerId, name: teamName, deleted_at: null });
      if (!team) {
        team = await Team.create({ user_id: ownerId, name: teamName, status: 'active' });
      }
      const perms = await Permission.find({
        slug: { $in: permSlugs }
      }).lean();
      for (const perm of perms) {
        await TeamPermission.findOneAndUpdate(
          { team_id: team._id, permission_id: perm._id },
          { $setOnInsert: { team_id: team._id, permission_id: perm._id } },
          { upsert: true }
        );
      }
      teamId = team._id;
    }

    let user = await User.findOne({ email });
    if (user) {
      const isPrimaryOwnerOrSuper =
        targetRoleName === 'super_admin' ||
        !ownerId ||
        String(user._id) === String(ownerId);
      user.role_id = roleDoc._id;
      user.role_key = roleKeyMap[desk];
      user.team_id = teamId || null;
      user.created_by = targetRoleName === 'agent'
        ? (ownerId || null)
        : (isPrimaryOwnerOrSuper ? null : ownerId);
      if (name) user.name = name;
      if (password) user.password = await bcrypt.hash(password, 10);
      user.status = true;
      user.deleted_at = null;
      user.email_verified = true;
      user.is_verified = true;
      await user.save();
      console.log(`[grant-jathre-access] Updated ${email} -> role=${targetRoleName}, role_key=${user.role_key}, owner=${ownerId || 'none'}, workspace=${workspace?.name || 'none'}`);
    } else {
      if (!password) {
        throw new Error('User not found; provide --password=<pass> to create a new account.');
      }
      const hashedPassword = await bcrypt.hash(password, 10);
      user = await User.create({
        name: name || `Jathre ${desk.toUpperCase()}`,
        email,
        password: hashedPassword,
        role_id: roleDoc._id,
        role_key: roleKeyMap[desk],
        team_id: teamId,
        created_by: targetRoleName === 'super_admin' ? null : (ownerId || null),
        email_verified: true,
        is_verified: true,
        status: true
      });
      console.log(`[grant-jathre-access] Created ${email} -> role=${targetRoleName}, role_key=${user.role_key}, owner=${ownerId || 'none'}, workspace=${workspace?.name || 'none'}`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('[grant-jathre-access] Error:', err.message);
  process.exit(1);
});
