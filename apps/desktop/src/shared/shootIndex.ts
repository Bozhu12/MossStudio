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
