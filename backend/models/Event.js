import mongoose from 'mongoose';

export const eventTypes = ['workshop', 'webinar', 'conference', 'competition', 'community'];
export const eventFormats = ['online', 'in-person', 'hybrid'];

export const eventQualifications = {
  user: ['user', 'creator', 'editor', 'translator', 'operator', 'staff', 'owner'],
  creator: ['creator', 'staff', 'owner'],
  editor: ['editor', 'staff', 'owner'],
  translator: ['translator', 'staff', 'owner'],
  operator: ['operator', 'staff', 'owner'],
  staff: ['staff', 'owner'],
  owner: ['owner']
};

const eventSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 120 },
  summary: { type: String, required: true, trim: true, maxlength: 280 },
  article: { type: String, required: true, trim: true, maxlength: 20000 },
  type: { type: String, required: true, enum: eventTypes },
  format: { type: String, required: true, enum: eventFormats },
  startsAt: { type: Date, required: true, index: true },
  endsAt: { type: Date, required: true },
  organizer: { type: String, required: true, trim: true, maxlength: 120 },
  location: { type: String, trim: true, maxlength: 200 },
  capacity: { type: Number, min: 1, max: 100000 },
  coverUrl: { type: String, maxlength: 2048 },
  registrationUrl: { type: String, maxlength: 2048 },
  ratingEnabled: { type: Boolean, default: false },
  ratingGuestAllowed: { type: Boolean, default: false },
  ratingTeams: [{ type: String, trim: true, required: true, maxlength: 80 }],
  ratingRounds: [{
    openedAt: { type: Date, required: true },
    closedAt: Date,
    ballots: [{
      _id: false,
      user: mongoose.Schema.Types.ObjectId,
      guestKey: String,
      scores: [Number]
    }]
  }],
  ratingBatches: {
    select: false,
    type: [{
      savedAt: { type: Date, required: true },
      teams: [String],
      rounds: [{
        _id: false,
        roundId: { type: mongoose.Schema.Types.ObjectId, required: true },
        openedAt: Date,
        closedAt: Date,
        scores: [Number],
        neutralCounts: [Number],
        voteCount: Number
      }],
      totals: [Number]
    }]
  },
  attachments: [{
    _id: false,
    name: { type: String, required: true, trim: true, maxlength: 120 },
    url: { type: String, required: true, maxlength: 2048 }
  }],
  positions: [{
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 280 },
    capacity: { type: Number, min: 1, max: 100000 },
    minimumRole: { type: String, enum: Object.keys(eventQualifications), default: 'user' }
  }],
  registrations: [{ _id: false, user: mongoose.Schema.Types.ObjectId, position: mongoose.Schema.Types.ObjectId, code: String }],
  attendees: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true, optimisticConcurrency: true });

export default mongoose.model('Event', eventSchema);
