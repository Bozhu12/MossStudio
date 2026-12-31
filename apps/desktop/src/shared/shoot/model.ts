import { z } from 'zod'
import { DIMENSION_STEP, MAX_DIMENSION, PIXEL_BUDGET_MESSAGE, MIN_DIMENSION, withinPixelBudget } from '../imageGeometry'

/**
 * Persisted document of 快速出片: a recipe (four axes plus copies and size) is
 * expanded once into a batch of tasks whose `request` is frozen at enqueue time.
 * Reference paths in `request` point at local files inside the project's assets
 * folder so main's `validateJobInputs` imageRoots check accepts them unchanged.
 * Main only stores these JSON documents; the renderer drives task states.
 */

const id = z.string().min(1).max(120)
const pathLike = z.string().min(1).max(4096)
const dimension = z.number().int().min(MIN_DIMENSION).max(MAX_DIMENSION).multipleOf(DIMENSION_STEP)

/** Hard cap on how many combinations one batch may hold (also bounds schema arrays). */
export const MAX_BATCH_TASKS = 64

export const SHOOT_AXES = ['portrait', 'outfit', 'pose', 'style'] as const
export const shootAxisIdSchema = z.enum(SHOOT_AXES)

export const shootCreditSchema = z.object({
  source: z.string().min(1).max(200),
  author: z.string().max(200),
  license: z.string().min(1).max(200),
  licenseUrl: z.string().max(2048),
  page: z.string().max(2048).optional(),
})

export const shootAssetRefSchema = z.object({
  sourceId: z.string().min(1).max(120),
  assetId: z.string().max(200).optional(),
  name: z.string().max(200),
  thumb: z.string().max(2048).optional(),
  full: z.string().max(2048).optional(),
  localPath: pathLike.optional(),
  credit: shootCreditSchema.optional(),
  rating: z.enum(['sfw', 'r18']),
  tags: z.array(z.string().max(100)).max(64).optional(),
})

/** Phase 1 pose is a reference picture and/or text; phase 2 adds an optional `control` field here. */
export const shootPoseSchema = z.object({
  asset: shootAssetRefSchema.optional(),
  description: z.string().max(2000),
})

export const shootLoraSchema = z.object({
  id: z.string().min(1).max(160),
  strength: z.number().min(0).max(2),
})

export const shootStylePresetSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(60),
  prompt: z.string().max(4000),
  negative: z.string().max(4000).optional(),
  lora: shootLoraSchema.optional(),
})

/** Local style sample chosen in the lightbox as the task's style reference picture. */
export const shootStyleReferenceSchema = z.object({
  styleId: z.string().min(1).max(80),
  imageId: z.string().min(1).max(120),
  /** Runtime-resolved local path of the sample, validated by main's styles-image handler. */
  path: pathLike,
  /** Manifest-relative sample file (`images/img-0001.png`), kept for display only. */
  file: z.string().min(1).max(300).optional(),
  author: z.string().max(300).optional(),
  license: z.string().max(300).optional(),
})

export const SHOOT_COPIES = [1, 2, 4, 8] as const
export const shootCopiesSchema = z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)])

export const shootRecipeSchema = z.object({
  projectId: id,
  portraits: z.array(shootAssetRefSchema).max(MAX_BATCH_TASKS),
  outfits: z.array(shootAssetRefSchema).max(MAX_BATCH_TASKS),
  poses: z.array(shootPoseSchema).max(MAX_BATCH_TASKS),
  styleIds: z.array(z.string().min(1).max(80)).max(32),
  styleReference: shootStyleReferenceSchema.optional(),
  copies: shootCopiesSchema,
  draft: z.boolean(),
  size: z.object({ width: dimension, height: dimension }).refine((size) => withinPixelBudget(size), PIXEL_BUDGET_MESSAGE),
  portraitStrength: z.number().min(0.5).max(1.5).optional(),
  extraPrompt: z.string().max(8000),
})

export const shootComboSchema = z.object({
  portrait: shootAssetRefSchema,
  outfit: shootAssetRefSchema.optional(),
  pose: shootPoseSchema.optional(),
  style: shootStylePresetSchema,
  styleReference: shootStyleReferenceSchema.optional(),
})

export const SHOOT_TASK_STATES = ['queued', 'sending', 'running', 'waiting', 'done', 'failed', 'cancelled'] as const
export const shootTaskStateSchema = z.enum(SHOOT_TASK_STATES)
export const SHOOT_BATCH_STATES = ['active', 'paused', 'finished'] as const
export const shootBatchStateSchema = z.enum(SHOOT_BATCH_STATES)

const jobControlSchema = z.object({
  adapter: pathLike,
  loraStrength: z.number().min(-10).max(10).optional(),
  images: z
    .array(
      z.object({
        kind: z.string().min(1).max(64),
        path: pathLike,
        strength: z.number().min(0).max(10),
        start: z.number().min(0).max(1),
        end: z.number().min(0).max(1),
      }),
    )
    .max(16),
})

const jobSamplingSchema = z.object({
  sampler: z.string().min(1).max(64).optional(),
  scheduler: z.string().min(1).max(64).optional(),
  shift: z.number().optional(),
  hires: z
    .object({
      width: z.number().int().min(64).max(MAX_DIMENSION).multipleOf(DIMENSION_STEP),
      height: z.number().int().min(64).max(MAX_DIMENSION).multipleOf(DIMENSION_STEP),
      steps: z.number().int().min(0).max(1000).optional(),
      strength: z.number().min(0).max(1).optional(),
    })
    .optional(),
  stepCache: z.string().min(1).max(32).optional(),
  cfgTruncation: z.number().min(0).max(1).optional(),
})

export const shootTaskRequestSchema = z.object({
  prompt: z.string().min(1).max(32_768),
  negative: z.string().max(8000),
  // `paths` is empty when the engine cannot read pictures or the portrait is text-only; submit omits the pool then.
  visionReferences: z.object({
    paths: z.array(pathLike).max(4),
    maxPixels: z.number().int().min(1024).max(4_194_304),
    weight: z.number().min(0).max(2).optional(),
  }),
  references: z.object({ paths: z.array(pathLike).min(1).max(4), maxEdge: z.number().int().min(16).max(2048).optional() }).optional(),
  control: jobControlSchema.optional(),
  adapters: z.array(shootLoraSchema).max(16),
  width: dimension,
  height: dimension,
  steps: z.number().int().min(1).max(200),
  cfg: z.number().min(0).max(30),
  sampling: jobSamplingSchema.optional(),
})

export const shootOutputSchema = z.object({
  path: pathLike,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  seed: z.number().int().min(0),
})

export const shootTaskSchema = z.object({
  id: id,
  index: z.number().int().min(0),
  combo: shootComboSchema,
  request: shootTaskRequestSchema,
  credits: z.array(shootCreditSchema).max(16),
  state: shootTaskStateSchema,
  attempts: z.number().int().min(0),
  retryAt: z.string().max(40).optional(),
  jobId: z.string().max(200).optional(),
  error: z.string().max(2000).optional(),
  outputs: z.array(shootOutputSchema).max(32).optional(),
  kept: z.boolean().optional(),
  progress: z.number().min(0).max(100).optional(),
  startedAt: z.string().max(40).optional(),
  finishedAt: z.string().max(40).optional(),
})

export const shootBatchSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  id: id,
  projectId: id,
  title: z.string().min(1).max(120),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40).optional(),
  recipe: shootRecipeSchema,
  tasks: z.array(shootTaskSchema).max(MAX_BATCH_TASKS),
  state: shootBatchStateSchema,
})

/** What main receives on `shoot:save`; main assigns `id` and `createdAt` for a new batch. */
export const shootBatchSaveSchema = shootBatchSchema.omit({ id: true, createdAt: true }).extend({
  id: id.optional(),
  createdAt: z.string().max(40).optional(),
})

export type ShootAxisId = z.infer<typeof shootAxisIdSchema>
export type ShootCredit = z.infer<typeof shootCreditSchema>
export type ShootAssetRef = z.infer<typeof shootAssetRefSchema>
export type ShootPose = z.infer<typeof shootPoseSchema>
export type ShootStylePreset = z.infer<typeof shootStylePresetSchema>
export type ShootStyleReference = z.infer<typeof shootStyleReferenceSchema>
export type ShootCopies = z.infer<typeof shootCopiesSchema>
export type ShootRecipe = z.infer<typeof shootRecipeSchema>
export type ShootCombo = z.infer<typeof shootComboSchema>
export type ShootTaskState = z.infer<typeof shootTaskStateSchema>
export type ShootBatchState = z.infer<typeof shootBatchStateSchema>
export type ShootTaskRequest = z.infer<typeof shootTaskRequestSchema>
export type ShootOutput = z.infer<typeof shootOutputSchema>
export type ShootTask = z.infer<typeof shootTaskSchema>
export type ShootBatch = z.infer<typeof shootBatchSchema>
export type ShootBatchSave = z.infer<typeof shootBatchSaveSchema>

/** Short random id for a batch or task file name, matching the pattern `manga-` uses in main. */
export function newShootId(prefix: string, random: () => number = Math.random): string {
  return `${prefix}-${Math.floor(random() * 0xffffffff)
    .toString(36)
    .padStart(7, '0')}${Date.now().toString(36).slice(-4)}`
}
