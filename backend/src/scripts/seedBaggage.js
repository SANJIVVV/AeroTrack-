import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { generateReference } from '@aerotrack/shared';
import { bootstrap } from '../bootstrap.js';
import { AuditEvent, Baggage, BaggageEvent, Flight, User } from '../models/index.js';
import { ensureDirectory } from '../services/flights.js';

const DEFAULT_BAGS = [
  { description: 'Navy hard-shell carry-on suitcase', color: 'Navy', weightKg: 9.5 },
  { description: 'Black 28-inch spinner luggage', color: 'Black', weightKg: 21.0 },
  { description: 'Silver aluminum cabin trolley', color: 'Silver', weightKg: 8.2 },
  { description: 'Olive canvas duffel bag', color: 'Olive', weightKg: 14.4 },
  { description: 'Burgundy polycarbonate check-in case', color: 'Burgundy', weightKg: 18.7 },
  { description: 'Charcoal laptop & camera backpack', color: 'Charcoal', weightKg: 6.8 },
  { description: 'Teal expandable medium suitcase', color: 'Teal', weightKg: 16.3 },
  { description: 'Tan leather weekender holdall', color: 'Tan', weightKg: 11.1 },
  { description: 'Crimson sports equipment bag', color: 'Red', weightKg: 22.5 },
  { description: 'Slate grey business garment bag', color: 'Grey', weightKg: 10.0 },
];

await bootstrap();
await ensureDirectory(new Date());

// 1. Convert any bags registered by real users (isDemo: false) to operational (isDemo: false).
const realUsers = await User.find({ isDemo: false }, { _id: 1 }).lean();
const realUserIds = realUsers.map((u) => u._id);
const converted = await Baggage.updateMany({ owner: { $in: realUserIds }, isDemo: true }, { $set: { isDemo: false } });
if (converted.modifiedCount > 0) {
  const realBags = await Baggage.find({ owner: { $in: realUserIds } }, { _id: 1, reference: 1 }).lean();
  const realBagIds = realBags.map((b) => b._id);
  const realRefs = realBags.map((b) => b.reference);
  await BaggageEvent.updateMany({ baggage: { $in: realBagIds }, isDemo: true }, { $set: { isDemo: false, source: 'verified' } });
  await AuditEvent.updateMany({ targetId: { $in: realRefs }, isDemo: true }, { $set: { isDemo: false } });
}

// 2. Ensure passenger@aerotrack.com has at least 10 operational registered bags.
const passenger = await User.findOne({ email: 'passenger@aerotrack.com', isDemo: false });
if (!passenger) {
  console.error('passenger@aerotrack.com not found.');
  process.exit(1);
}

const flights = await Flight.find({ status: { $nin: ['LANDED', 'CANCELLED', 'DEPARTED', 'IN_AIR'] } })
  .sort({ scheduledDeparture: 1 })
  .limit(10)
  .lean();

if (flights.length === 0) {
  console.error('No eligible flights found.');
  process.exit(1);
}

const existingCount = await Baggage.countDocuments({ isDemo: false });
let created = 0;
for (let i = 0; existingCount + created < 10 && i < DEFAULT_BAGS.length; i++) {
  const spec = DEFAULT_BAGS[i];
  const flight = flights[i % flights.length];
  let bag = null;
  for (let attempt = 0; attempt < 5 && !bag; attempt++) {
    try {
      bag = await Baggage.create({
        reference: generateReference((n) => randomBytes(n)),
        owner: passenger._id,
        flight: flight._id,
        description: spec.description,
        color: spec.color,
        weightKg: spec.weightKg,
        isDemo: false,
      });
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
  }
  if (bag) {
    await BaggageEvent.create({
      baggage: bag._id,
      status: 'REGISTERED',
      actor: passenger._id,
      actorRole: passenger.role,
      method: 'system',
      note: 'Registered by passenger',
      occurredAt: new Date(),
      isDemo: false,
      source: 'verified',
    });
    await AuditEvent.create({
      actor: passenger._id,
      actorRole: passenger.role,
      action: 'baggage.registered',
      targetType: 'baggage',
      targetId: bag.reference,
      meta: {},
      at: new Date(),
      isDemo: false,
    });
    created++;
  }
}

const totalOperational = await Baggage.countDocuments({ isDemo: false });
console.log(`Converted: ${converted.modifiedCount}, Created: ${created}, Total operational bags: ${totalOperational}`);
await mongoose.disconnect();
