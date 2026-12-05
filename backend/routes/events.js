import express from 'express';
import { randomBytes, createHmac } from 'node:crypto';
import mongoose from 'mongoose';
import Event, { eventFormats, eventTypes, eventQualifications } from '../models/Event.js';
import { protect } from '../middleware/auth.js';

const router = express.Router();
const canManageEvents = user => user.userType === 'owner';

function requireEventManager(req, res, next) {
  if (!canManageEvents(req.user)) {
    return res.status(403).json({ success: false, message: 'Only administrators can manage events.' });
  }
  next();
}

function readEvent(body) {
  const fields = {};
  for (const key of ['title', 'summary', 'article', 'type', 'format', 'organizer', 'location', 'coverUrl', 'registrationUrl']) {
    fields[key] = typeof body[key] === 'string' ? body[key].trim() : '';
  }
  if (!eventTypes.includes(fields.type) || !eventFormats.includes(fields.format)) {
    throw new Error('Choose a valid category and format.');
  }
  if (fields.format !== 'online' && !fields.location) {
    throw new Error('Enter a venue for in-person and hybrid events.');
  }
  for (const key of ['startsAt', 'endsAt']) {
    const value = body[key];
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
      throw new Error('Enter a valid start and end time.');
    }
    fields[key] = new Date(value);
  }
  if (fields.endsAt <= fields.startsAt) throw new Error('The end time must be after the start time.');

  for (const key of ['coverUrl', 'registrationUrl']) {
    if (!fields[key]) continue;
    let url;
    try { url = new URL(fields[key]); } catch { /* handled below */ }
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Use a valid HTTP or HTTPS link for the cover and registration.');
    }
    fields[key] = url.href;
  }
  fields.capacity = body.capacity == null || body.capacity === '' ? null : body.capacity;
  if (fields.capacity !== null && !Number.isSafeInteger(fields.capacity)) throw new Error('Capacity must be a whole number.');
  if (body.attachments !== undefined) {
    if (!Array.isArray(body.attachments)) throw new Error('Invalid event documents.');
    fields.attachments = body.attachments.map(document => {
      const name = typeof document?.name === 'string' ? document.name.trim() : '';
      const link = typeof document?.url === 'string' ? document.url.trim() : '';
      if (!name) throw new Error('Enter a name for every document.');
      let url;
      try { url = new URL(link); } catch { /* handled below */ }
      if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('Use a valid HTTP or HTTPS link for each document.');
      }
      return { name, url: url.href };
    });
  }
  if (body.positions !== undefined) {
    if (!Array.isArray(body.positions)) throw new Error('Invalid registration positions.');
    fields.positions = body.positions.map(({ _id, name, description, capacity, minimumRole }) => {
      if (capacity != null && !Number.isSafeInteger(capacity)) throw new Error('Position capacity must be a whole number.');
      return { _id, name, description, capacity, minimumRole };
    });
  }
  return fields;
}

router.get('/permissions', protect, (req, res) => {
  res.json({ success: true, data: { canManage: canManageEvents(req.user) } });
});

router.get('/', async (req, res) => {
  try {
    const events = await Event.find().select('-article -createdBy -registrations -positions -attachments').sort({ startsAt: 1, _id: 1 }).lean();
    for (const event of events) {
      event.attendeeCount = event.attendees?.length || 0;
      delete event.attendees;
    }
    res.json({ success: true, data: events });
  } catch (error) {
    console.error('Error loading events:', error);
    res.status(500).json({ success: false, message: 'Could not load events.' });
  }
});

function roster(event, viewer) {
  const entries = new Map((event.registrations || []).map(r => [String(r.user), r]));
  return (event.attendees || []).map(user => {
    const entry = entries.get(String(user._id));
    const result = { _id: user._id, username: user.username, position: entry?.position || null };
    if (viewer && (viewer.userType === 'owner' || user._id.equals(viewer._id))) result.code = entry?.code || createHmac('sha256', process.env.JWT_SECRET)
      .update(event._id + '/' + user._id).digest('hex').slice(0, 12).toUpperCase();
    return result;
  });
}

router.get('/:id', (req, res, next) => req.headers.authorization ? protect(req, res, next) : next(), async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.status(404).json({ success: false, message: 'Event not found.' });
  try {
    const event = await Event.findById(req.params.id).select('-createdBy').populate('attendees', 'username').lean();
    if (!event) return res.status(404).json({ success: false, message: 'Event not found.' });
    event.attendees = roster(event, req.user);
    delete event.registrations;
    res.set('Cache-Control', 'private, no-store').json({ success: true, data: event });
  } catch (error) {
    console.error('Error loading event:', error);
    res.status(500).json({ success: false, message: 'Could not load the event.' });
  }
});

async function saveEvent(req, res) {
  const { id } = req.params;
  if (id && !mongoose.isObjectIdOrHexString(id)) return res.status(404).json({ success: false, message: 'Event not found.' });
  let fields;
  try {
    fields = readEvent(req.body || {});
    await new Event({ ...fields, createdBy: req.user._id }).validate();
  } catch (error) {
    const message = error.errors ? Object.values(error.errors)[0].message : error.message;
    return res.status(400).json({ success: false, message });
  }
  try {
    const event = id ? await Event.findById(id) : new Event({ createdBy: req.user._id });
    if (!event) return res.status(404).json({ success: false, message: 'Event not found.' });
    event.set(fields);
    if (event.capacity && event.capacity < event.attendees.length) return res.status(409).json({ success: false, message: 'Capacity is below the current attendance.' });
    const counts = new Map();
    for (const r of event.registrations) {
      if (r.position) counts.set(String(r.position), (counts.get(String(r.position)) || 0) + 1);
    }
    if (new Set(event.positions.map(p => String(p._id))).size !== event.positions.length ||
        new Set(event.positions.map(p => p.name.toLowerCase())).size !== event.positions.length) {
      return res.status(400).json({ success: false, message: 'Each position needs a distinct name and ID.' });
    }
    for (const [positionId, count] of counts) {
      const position = event.positions.id(positionId);
      if (!position || (position.capacity && position.capacity < count)) return res.status(409).json({ success: false, message: 'An occupied position must retain enough places for its registrations.' });
    }
    await event.save();
    res.status(id ? 200 : 201).json({ success: true, data: { _id: event._id } });
  } catch (error) {
    if (error.name === 'VersionError') return res.status(409).json({ success: false, message: 'The event changed. Please retry.' });
    console.error('Error saving event:', error);
    res.status(500).json({ success: false, message: 'Could not save the event.' });
  }
}

router.post('/', protect, requireEventManager, saveEvent);
router.put('/:id', protect, requireEventManager, saveEvent);

async function updateRegistration(req, res) {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.status(404).json({ success: false, message: 'Event not found.' });
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const event = await Event.findById(req.params.id);
      if (!event) return res.status(404).json({ success: false, message: 'Event not found.' });
      const user = req.user._id;
      if (event.endsAt <= new Date()) return res.status(409).json({ success: false, message: 'This event has ended.' });
      if (req.method === 'DELETE') {
        event.attendees.pull(user);
        event.registrations = event.registrations.filter(entry => !user.equals(entry.user));
      } else if (!event.attendees.includes(user)) {
        const position = event.positions.id(req.body?.position);
        if (event.positions.length && !position) return res.status(400).json({ success: false, message: 'Choose a registration position.' });
        if (position && !eventQualifications[position.minimumRole].includes(req.user.userType)) return res.status(403).json({ success: false, message: 'Your account does not meet the position requirement.' });
        const occupied = position && event.registrations.filter(r => position._id.equals(r.position)).length;
        if ((event.capacity && event.attendees.length >= event.capacity) || (position?.capacity && occupied >= position.capacity)) {
          return res.status(409).json({ success: false, message: 'There are no places left.' });
        }
        let code;
        do { code = randomBytes(6).toString('hex').toUpperCase(); } while (event.registrations.some(r => r.code === code));
        event.attendees.push(user);
        event.registrations.push({ user, position: position?._id, code });
      }
      try { await event.save(); } catch (error) {
        if (error.name === 'VersionError') continue;
        throw error;
      }
      return res.json({ success: true });
    }
    res.status(409).json({ success: false, message: 'Attendance changed. Please try again.' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Could not update registration.' });
  }
}

router.put('/:id/registration', protect, updateRegistration);
router.delete('/:id/registration', protect, updateRegistration);

router.delete('/:id', protect, requireEventManager, async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.status(404).json({ success: false, message: 'Event not found.' });
  try {
    if (!await Event.findByIdAndDelete(req.params.id)) return res.status(404).json({ success: false, message: 'Event not found.' });
    res.json({ success: true });
  } catch {
    res.status(500).json({ success: false, message: 'Could not delete the event.' });
  }
});

export default router;
