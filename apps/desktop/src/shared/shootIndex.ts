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
