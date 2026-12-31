import type { ShootAssetRef, ShootRecipe } from '@shared/shoot/model'

export function asset(id: string, patch: Partial<ShootAssetRef> = {}): ShootAssetRef {
  return {
    sourceId: 'test-source',
    assetId: id,
    name: `素材 ${id}`,
    localPath: `/project/assets/${id}.png`,
    rating: 'sfw',
    ...patch,
  }
}

export function makeRecipe(patch: Partial<ShootRecipe> = {}): ShootRecipe {
  return {
    projectId: 'project-1',
    portraits: [asset('p1'), asset('p2')],
    outfits: [],
    poses: [],
    styleIds: ['realistic'],
    copies: 1,
    draft: true,
    size: { width: 1024, height: 1024 },
    extraPrompt: '',
    ...patch,
  }
}
