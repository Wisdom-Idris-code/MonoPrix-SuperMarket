import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../lib/config.js';
import { asyncHandler, HttpError } from '../lib/errors.js';
import { parseBody } from '../lib/validation.js';
import { emailProvider } from '../services/notifications.js';

const router = Router();

const contactLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many enquiries. Please try again later.', code: 'CONTACT_RATE_LIMITED' },
});

const contactSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().max(30).optional(),
  subject: z.string().trim().min(2).max(150),
  message: z.string().trim().min(10).max(2000),
  website: z.string().trim().max(0).optional(),
});

router.post('/', contactLimiter, asyncHandler(async (req, res) => {
  const input = parseBody(contactSchema, req);

  if (!config.RESEND_API_KEY || !config.RESEND_FROM_EMAIL || !config.RESEND_CONTACT_TO_EMAIL) {
    throw new HttpError(
      503,
      'Online enquiries are currently unavailable. Please call the store for assistance.',
      'CONTACT_NOT_CONFIGURED',
    );
  }

  await emailProvider.send({
    to: config.RESEND_CONTACT_TO_EMAIL,
    subject: `Website enquiry: ${input.subject}`,
    text: [
      `Name: ${input.name}`,
      `Email: ${input.email}`,
      `Phone: ${input.phone || 'Not provided'}`,
      '',
      input.message,
    ].join('\n'),
  });

  res.status(202).json({
    data: {
      received: true,
      message: 'Your enquiry was submitted successfully.',
    },
  });
}));

export default router;
