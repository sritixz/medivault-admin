// One-off upgrade for databases created before the mobile API (run: npm run migrate).
// Safe to run more than once.
import 'dotenv/config';
import mongoose from 'mongoose';
import { connectDB } from './config/db.js';
import { User } from './models/User.js';
import { MedicalRecord } from './models/MedicalRecord.js';
import { initialsOf } from './lib/http.js';
import { normalizePhone } from './mobile/sessions.js';

async function migrate() {
  await connectDB();

  // 1. The old unique email index treated a missing email as a duplicate; phone-only sign-up needs a partial index.
  const userIndexes = await User.collection.indexes();
  const oldEmail = userIndexes.find((i) => i.name === 'email_1' && !i.partialFilterExpression);
  if (oldEmail) {
    await User.collection.dropIndex('email_1');
    console.log('Dropped old email_1 index.');
  }

  // 2. Backfill family member fields and E.164 phones.
  const users = await User.find();
  let usersChanged = 0;
  for (const u of users) {
    let changed = false;
    if (!u.familyMembers.some((m) => m.isSelf)) {
      const self = u.familyMembers.find((m) => m.relation === 'Self');
      if (self) {
        self.isSelf = true;
        changed = true;
      }
    }
    for (const m of u.familyMembers) {
      if (!m.shortName) {
        m.shortName = m.name.split(' ')[0];
        changed = true;
      }
      if (!m.initials) {
        m.initials = initialsOf(m.name);
        changed = true;
      }
    }
    if (!u.phoneE164 && u.phone) {
      const e164 = normalizePhone(u.phone);
      if (e164 && !(await User.exists({ phoneE164: e164, _id: { $ne: u._id } }))) {
        u.phoneE164 = e164;
        changed = true;
      }
    }
    if (changed) {
      u.markModified('familyMembers');
      await u.save();
      usersChanged++;
    }
  }
  console.log(`Users updated: ${usersChanged}/${users.length}`);

  // 3. Records created by the admin seed have memberName but no memberId.
  const orphans = await MedicalRecord.find({ $or: [{ memberId: '' }, { memberId: { $exists: false } }], userId: { $ne: null } });
  let linked = 0;
  for (const r of orphans) {
    const owner = users.find((u) => String(u._id) === String(r.userId));
    const m = owner?.familyMembers.find((x) => x.name === r.memberName);
    if (m) {
      r.memberId = m.memberId;
      if (!r.provider) r.provider = r.doctor || r.facility || '';
      await r.save();
      linked++;
    }
  }
  console.log(`Records linked to a member: ${linked}/${orphans.length}`);

  // 4. Build every index declared in the models.
  for (const name of mongoose.modelNames()) {
    await mongoose.model(name).syncIndexes();
  }
  console.log('Indexes synced.');
  await mongoose.disconnect();
}

migrate().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
