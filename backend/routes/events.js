import express from 'express';
import { randomBytes, createHash, createHmac } from 'node:crypto';
import mongoose from 'mongoose';
import Event, { eventFormats, eventTypes, eventQualifications } from '../models/Event.js';
import { protect, authorize } from '../middleware/auth.js';

const router = express.Router();
const canManageEvents = user => user.userType === 'owner';
const canViewRatingStats = user => ['owner', 'staff'].includes(user.userType);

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
  if (body.ratingEnabled !== undefined || body.ratingTeams !== undefined) {
    if (typeof body.ratingEnabled !== 'boolean' || !Array.isArray(body.ratingTeams) ||
        body.ratingTeams.some(name => typeof name !== 'string' || !name.trim())) {
      throw new Error('Enter a name for each rating team.');
    }
    fields.ratingEnabled = body.ratingEnabled;
    fields.ratingTeams = body.ratingTeams.map(name => name.trim());
    if (fields.ratingEnabled && !fields.ratingTeams.length) throw new Error('Add at least one team to enable voting.');
    if (new Set(fields.ratingTeams.map(name => name.toLowerCase())).size !== fields.ratingTeams.length) {
      throw new Error('Team names must be distinct.');
    }
  }
  if (body.ratingGuestAllowed !== undefined) {
    if (typeof body.ratingGuestAllowed !== 'boolean') throw new Error('Choose a valid guest voting setting.');
    fields.ratingGuestAllowed = body.ratingGuestAllowed;
  }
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
  res.json({ success: true, data: {
    canManage: canManageEvents(req.user),
    canViewRatingStats: canViewRatingStats(req.user)
  } });
});

router.get('/', async (req, res) => {
  try {
    const events = await Event.find().select('-article -createdBy -registrations -positions -attachments -ratingRounds -ratingTeams').sort({ startsAt: 1, _id: 1 }).lean();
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

const optionalViewer = (req, res, next) => req.headers.authorization ? protect(req, res, next) : next();
const authenticateRatingAction = (req, res, next) =>
  req.params.action === 'vote' ? optionalViewer(req, res, next) : protect(req, res, next);

function ratingVoter(req) {
  if (req.user) return { user: req.user._id };
  const token = req.headers['x-guest-voter'];
  if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) return {};
  return { guestKey: createHash('sha256').update(req.params.id.toLowerCase() + '/' + token).digest('hex') };
}

function hasRatingBallot(round, voter) {
  if (voter.user) return round.ballots.some(ballot => ballot.user?.equals(voter.user));
  return Boolean(voter.guestKey && round.ballots.some(ballot => ballot.guestKey === voter.guestKey));
}

function summarizeRatingRound(round, teams, totals) {
  const scores = teams.map(() => 0);
  const neutralCounts = teams.map(() => 0);
  for (const ballot of round.ballots) {
    ballot.scores.forEach((score, index) => {
      if (score === null) return;
      scores[index] += score;
      totals[index] += score;
      if (score === 0) neutralCounts[index]++;
    });
  }
  return { scores, neutralCounts, voteCount: round.ballots.length };
}

function ratingSummary(event, voter) {
  const teams = event.ratingTeams || [];
  const totals = teams.map(() => 0);
  const rounds = (event.ratingRounds || []).map(round => ({
    ...summarizeRatingRound(round, teams, totals),
    id: round._id, closed: Boolean(round.closedAt),
    voted: hasRatingBallot(round, voter)
  }));
  return { enabled: Boolean(event.ratingEnabled), guestAllowed: Boolean(event.ratingGuestAllowed), teams, rounds, totals };
}

function saveRatingBatch(event) {
  const teams = [...event.ratingTeams];
  const totals = teams.map(() => 0);
  const rounds = event.ratingRounds.map(round => ({
    roundId: round._id,
    openedAt: round.openedAt,
    closedAt: round.closedAt,
    ...summarizeRatingRound(round, teams, totals)
  }));
  event.ratingBatches.push({ savedAt: new Date(), teams, rounds, totals });
}

function matchesRatingRounds(roundIds, rounds) {
  return Array.isArray(roundIds) && roundIds.length === rounds.length &&
    rounds.every((round, index) => roundIds[index] === String(round._id));
}

router.get('/:id', optionalViewer, async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.status(404).json({ success: false, message: 'Event not found.' });
  try {
    const event = await Event.findById(req.params.id).select('-createdBy').populate('attendees', 'username').lean();
    if (!event) return res.status(404).json({ success: false, message: 'Event not found.' });
    event.attendees = roster(event, req.user);
    delete event.registrations;
    event.ratingRoundCount = event.ratingRounds?.length || 0;
    delete event.ratingRounds;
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
    if (event.ratingRounds.length && fields.ratingTeams &&
        (fields.ratingEnabled !== event.ratingEnabled || JSON.stringify(fields.ratingTeams) !== JSON.stringify(event.ratingTeams))) {
      return res.status(409).json({ success: false, message: 'Voting settings and teams are locked once the first round starts.' });
    }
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

router.get('/:id/rating', optionalViewer, async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.status(404).json({ success: false, message: 'Event not found.' });
  try {
    const event = await Event.findById(req.params.id).select('ratingEnabled ratingGuestAllowed ratingTeams ratingRounds').lean();
    if (!event) return res.status(404).json({ success: false, message: 'Event not found.' });
    res.set('Cache-Control', 'private, no-store').json({ success: true, data: ratingSummary(event, ratingVoter(req)) });
  } catch {
    res.status(500).json({ success: false, message: 'Could not load voting.' });
  }
});

function sendRatingStats(res, event) {
  const batches = [...(event.ratingBatches || [])].reverse();
  return res.set('Cache-Control', 'private, no-store').json({
    success: true, data: { title: event.title, batches }
  });
}

router.get('/:id/rating/stats', protect, authorize('owner', 'staff'), async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.status(404).json({ success: false, message: 'Event not found.' });
  try {
    const event = await Event.findById(req.params.id).select('title +ratingBatches').lean();
    if (!event) return res.status(404).json({ success: false, message: 'Event not found.' });
    sendRatingStats(res, event);
  } catch {
    res.status(500).json({ success: false, message: 'Could not load voting statistics.' });
  }
});

router.delete('/:id/rating/stats/:batchId?', protect, requireEventManager, async (req, res) => {
  const { id, batchId } = req.params;
  if (!mongoose.isObjectIdOrHexString(id) || (batchId && !mongoose.isObjectIdOrHexString(batchId))) {
    return res.status(404).json({ success: false, message: 'Event or saved batch not found.' });
  }
  try {
    const event = await Event.findById(id).select('+ratingBatches');
    if (!event) return res.status(404).json({ success: false, message: 'Event not found.' });
    if (batchId) {
      const batch = event.ratingBatches.id(batchId);
      if (batch) batch.deleteOne();
    } else {
      const batchIds = new Set(Array.isArray(req.body?.batchIds) ? req.body.batchIds : []);
      if (batchIds.size !== event.ratingBatches.length ||
          event.ratingBatches.some(batch => !batchIds.has(String(batch._id)))) {
        return res.status(409).json({ success: false, message: 'Saved batches changed. Review the list and try again.' });
      }
      event.ratingBatches = [];
    }
    if (event.isModified('ratingBatches')) await event.save();
    return sendRatingStats(res, event);
  } catch (error) {
    if (error.name === 'VersionError') {
      return res.status(409).json({ success: false, message: 'The event changed. Please try again.' });
    }
    res.status(500).json({ success: false, message: 'Could not delete voting statistics.' });
  }
});

router.post('/:id/rating/:action', authenticateRatingAction, async (req, res) => {
  const { id, action } = req.params;
  if (!mongoose.isObjectIdOrHexString(id) || !['open', 'close', 'vote', 'delete', 'clear', 'save'].includes(action)) {
    return res.status(404).json({ success: false, message: 'Voting action not found.' });
  }
  if (action !== 'vote' && !canManageEvents(req.user)) {
    return res.status(403).json({ success: false, message: 'Only the owner can manage rounds.' });
  }
  const voter = ratingVoter(req);
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const event = await Event.findById(id).select(action === 'save' ? '+ratingBatches' : '');
      if (!event) return res.status(404).json({ success: false, message: 'Event not found.' });
      if (!event.ratingEnabled) return res.status(409).json({ success: false, message: 'Voting is disabled.' });
      if (action === 'vote' && !voter.user) {
        if (!event.ratingGuestAllowed) return res.status(401).json({ success: false, message: 'Sign in to vote.' });
        if (!voter.guestKey) return res.status(400).json({ success: false, message: 'Could not identify this guest browser.' });
      }
      const round = event.ratingRounds.at(-1);
      const active = round && !round.closedAt;
      if (action === 'delete') {
        const index = event.ratingRounds.findIndex(item => String(item._id) === req.body?.roundId);
        if (index === -1) return res.status(409).json({ success: false, message: 'This round no longer exists.' });
        event.ratingRounds.splice(index, 1);
      } else if (action === 'clear' || action === 'save') {
        if (!matchesRatingRounds(req.body?.roundIds, event.ratingRounds)) {
          return res.status(409).json({ success: false, message: 'The rounds changed. Refresh and try again.' });
        }
        if (!round) return res.status(409).json({ success: false, message: 'There are no rounds.' });
        if (action === 'clear') {
          event.ratingRounds = [];
        } else {
          if (active) return res.status(409).json({ success: false, message: 'Close the active round before saving.' });
          const alreadySaved = event.ratingBatches.some(batch =>
            matchesRatingRounds(batch.rounds.map(item => String(item.roundId)), event.ratingRounds));
          if (alreadySaved) return res.status(409).json({ success: false, message: 'These rounds were already saved together.' });
          saveRatingBatch(event);
        }
      } else if (action === 'open') {
        if (active) return res.status(409).json({ success: false, message: 'Close the active round first.' });
        if ((req.body?.roundId ?? null) !== (round ? String(round._id) : null)) {
          return res.status(409).json({ success: false, message: 'The rounds changed. Refresh and try again.' });
        }
        event.ratingRounds.push({ openedAt: new Date() });
      } else {
        if (!active || String(round._id) !== req.body?.roundId) {
          return res.status(409).json({ success: false, message: 'This round is no longer open.' });
        }
        if (action === 'close') {
          round.closedAt = new Date();
        } else {
          const scores = req.body?.scores;
          if (!Array.isArray(scores) || scores.length !== event.ratingTeams.length ||
              scores.every(score => score === null) ||
              scores.some(score => score !== null && (!Number.isInteger(score) || score < 0 || score > 10))) {
            return res.status(400).json({ success: false, message: 'Choose Neutral or a score from 1 to 10 for at least one team.' });
          }
          if (hasRatingBallot(round, voter)) {
            return res.status(409).json({ success: false, message: 'You already voted in this round.' });
          }
          round.ballots.push({ ...voter, scores });
        }
      }
      try { await event.save(); } catch (error) {
        if (error.name === 'VersionError') continue;
        throw error;
      }
      return res.json({ success: true, data: ratingSummary(event, voter) });
    }
    res.status(409).json({ success: false, message: 'Voting changed. Please try again.' });
  } catch {
    res.status(500).json({ success: false, message: 'Could not update voting.' });
  }
});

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
