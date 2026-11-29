import express from 'express';
import Subject from '../models/Subject.js';
import Domain from '../models/Domain.js';
import Category from '../models/Category.js';
import Lesson from '../models/Lesson.js';
import Problem from '../models/Problem.js';
import { createHash } from 'node:crypto';

const router = express.Router();

router.get('/daily-pick', async (req, res) => {
  try {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest' }).format(new Date());
    const seed = createHash('sha256').update(day).digest();
    async function pick(model, filter, type, offset) {
      const count = await model.countDocuments(filter);
      if (!count) return null;
      const lesson = type === 'lesson';
      const query = model.findOne(filter).sort({ _id: 1 }).skip(seed.readUInt32BE(offset) % count)
        .select(lesson ? 'title category' : 'title subject');
      if (lesson) query.populate('category', 'name');
      const item = await query.lean();
      return item && { id: item._id, title: item.title, topic: lesson ? item.category?.name : item.subject };
    }

    const [problem, lesson] = await Promise.all([
      pick(Problem, {}, 'problem', 0),
      pick(Lesson, { status: 'published', category: { $ne: null } }, 'lesson', 4)
    ]);
    res.json({ success: true, data: { problem, lesson } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Could not load the daily selection.' });
  }
});

// @route   GET /api/stats
// @desc    Get platform statistics
// @access  Public
router.get('/', async (req, res) => {
  try {
    const [totalSubjects, totalDomains, totalCategories, totalLessons] = await Promise.all([
      Subject.countDocuments(),
      Domain.countDocuments(),
      Category.countDocuments(),
      Lesson.countDocuments({ status: 'published' })
    ]);

    res.json({
      success: true,
      data: {
        totalSubjects,
        totalDomains,
        totalCategories,
        totalLessons
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
