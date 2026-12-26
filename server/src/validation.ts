import { z } from 'zod';
import { config } from './config.js';

const controlChars = /[\u0000-\u001f\u007f]/g;

export const roomCodeSchema = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase().replace(/[^A-Z0-9]/g, ''))
  .pipe(z.string().regex(/^[A-Z0-9]{6}$/, 'Room code must contain 6 letters or digits'));

export const displayNameSchema = z
  .string()
  .transform((v) => v.replace(controlChars, '').replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(1).max(32));

export const titleSchema = z
  .string()
  .transform((v) => v.replace(controlChars, '').replace(/\s+/g, ' ').trim())
  .pipe(z.string().max(80));

export const passwordSchema = z.string().max(128);

export const createRoomSchema = z.object({
  displayName: displayNameSchema,
  title: titleSchema.optional().default(''),
  password: z
    .string()
    .max(128)
    .optional()
    .default('')
    .refine((v) => v.length === 0 || v.length >= 4, 'Password must be at least 4 characters'),
});

export const joinRoomSchema = z.object({
  roomCode: roomCodeSchema,
  displayName: z.string().max(80).optional().default(''),
  password: passwordSchema.optional().default(''),
  resumeToken: z.string().max(256).optional(),
  client: z
    .object({
      platform: z.string().max(32).optional(),
      version: z.string().max(32).optional(),
    })
    .optional(),
});

export const playbackUpdateSchema = z.object({
  isPlaying: z.boolean(),
  position: z.number().finite().min(0).max(172_800),
  duration: z.number().finite().min(0).max(172_800),
  volume: z.number().finite().min(0).max(1),
  muted: z.boolean(),
  playbackRate: z.number().finite().min(0.25).max(4),
  buffering: z.boolean(),
  sourceActive: z.boolean(),
  sourceType: z.enum(['none', 'file', 'url']),
  sourceName: z
    .string()
    .max(200)
    .nullable()
    .transform((v) => (v ? v.replace(controlChars, '').trim() : null)),
});

const iceCandidateSchema = z.object({
  candidate: z.string().max(4096).optional(),
  sdpMid: z.string().max(128).nullable().optional(),
  sdpMLineIndex: z.number().int().min(0).max(1024).nullable().optional(),
  usernameFragment: z.string().max(512).nullable().optional(),
});

export const rtcSignalSchema = z.object({
  targetId: z.string().min(1).max(64),
  kind: z.enum(['offer', 'answer', 'ice']),
  data: z.object({
    pcId: z.string().min(1).max(96),
    sdp: z.string().max(120_000).optional(),
    candidate: iceCandidateSchema.nullable().optional(),
  }),
});

export const chatSendSchema = z.object({
  text: z
    .string()
    .transform((v) => v.replace(controlChars, '').trim())
    .pipe(z.string().min(1).max(config.chatMaxLength)),
});

/** Call signaling is relayed opaquely: only shape and size are validated. */
export const callJoinSchema = z
  .object({
    cameraOn: z.boolean().optional().default(false),
  })
  .optional()
  .default({ cameraOn: false });

export const callMediaSchema = z.object({
  cameraOn: z.boolean(),
});

export const leaveSchema = z
  .object({
    closeRoom: z.boolean().optional().default(false),
  })
  .optional()
  .default({ closeRoom: false });

export function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'Invalid input';
  const path = issue.path.join('.');
  return path ? `${path}: ${issue.message}` : issue.message;
}
