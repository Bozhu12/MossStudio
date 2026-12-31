/**
 * Where the 出片 remote asset index is published. The index holds metadata only;
 * pictures stay on their source hosts and load at run time (ADR-0021).
 *
 * Point `MOSSSTUDIO_SHOOT_INDEX_URL` at another URL to override the default
 * without editing code (for example while moving the index repository).
 */
export const SHOOT_INDEX_URL = 'https://raw.githubusercontent.com/Bozhu12/mossstudio-shoot-index/main/index.json'
export const SHOOT_INDEX_JSDELIVR_URL = 'https://cdn.jsdelivr.net/gh/Bozhu12/mossstudio-shoot-index@main/index.json'
export const SHOOT_INDEX_URL_ENV = 'MOSSSTUDIO_SHOOT_INDEX_URL'

/**
 * Runtime full-catalog metadata published by the reference site as plain JSON.
 * Only metadata is fetched and cached; every picture still loads on demand from
 * the hosts in `allowedHosts` through main's read-only cache.
 */
export const SHOOT_CATALOG_ORIGIN = 'https://ai-pose-gallery.anhao.app'
export const SHOOT_CATALOG_FILES = {
  portraits: '/data/portrait-zh.json',
  poses: '/data/pose-zh.json',
  outfitsGia: '/data/costume-zh.json',
  outfitsGiaAnime: '/data/costume-gia-anime-zh.json',
  outfitsShisei: '/data/costume-shisei-zh.json',
  outfitsChara: '/data/costume-anime-zh.json',
} as const
export const SHOOT_CATALOG_ALLOWED_HOSTS = [
  'ai-pose-gallery.anhao.app',
  'ai-costume-gallery.pages.dev',
  'ai-costume-anime-gallery.pages.dev',
  'charadb-2fi.pages.dev',
] as const

/**
 * Sources whose licence allows a local, self-use offline pack (CC0 1.0 only).
 *
 * Licence evidence checked 2026-12-31:
 * - anhao-portraits: https://ai-pose-gallery.anhao.app/guide states the
 *   portrait library follows CC0 1.0 (1,499 pictures, author ギア/@giaaibusi).
 * - shisei-costumes: the repository's images/ and data/ are dedicated to the
 *   public domain under CC0 1.0 via LICENSE-images
 *   (https://github.com/wquguru/shisei/blob/main/LICENSE-images). The
 *   repository root LICENSE is Apache-2.0 and covers code only; the site asks
 *   to credit the source (57 outfits).
 *
 * The other four sources (anhao poses, ギア realistic/anime costumes, CharaDB)
 * explicitly forbid bulk download, automatic collection, mirroring and
 * reposting in their terms, so they are never mirrored. This whitelist is
 * hard-coded on purpose; main also requires the index source to declare
 * license 'CC0-1.0' (dual check in main/services/shootMirror.ts).
 */
export const SHOOT_MIRROR_LICENSE = 'CC0-1.0'
export const SHOOT_MIRROR_SOURCES = {
  'anhao-portraits': {
    license: SHOOT_MIRROR_LICENSE,
    licenseSource: 'https://ai-pose-gallery.anhao.app/guide',
    catalogFile: SHOOT_CATALOG_FILES.portraits,
    catalogName: 'portrait-zh.json',
    expectedAssets: 1499,
  },
  'shisei-costumes': {
    license: SHOOT_MIRROR_LICENSE,
    licenseSource: 'https://github.com/wquguru/shisei/blob/main/LICENSE-images',
    catalogFile: SHOOT_CATALOG_FILES.outfitsShisei,
    catalogName: 'costume-shisei-zh.json',
    expectedAssets: 57,
  },
} as const

export type ShootMirrorSourceId = keyof typeof SHOOT_MIRROR_SOURCES

export function isShootMirrorSourceId(id: string): id is ShootMirrorSourceId {
  return Object.prototype.hasOwnProperty.call(SHOOT_MIRROR_SOURCES, id)
}

/** Assets in the CC0 offline pack (1,499 portraits + 57 Shisei outfits = 1,556). */
export const SHOOT_MIRROR_TOTAL_ASSETS = Object.values(SHOOT_MIRROR_SOURCES).reduce((sum, source) => sum + source.expectedAssets, 0)
