import type { ShootStylePreset } from './model'

/**
 * The 12 built-in style presets of 快速出片. Style is text only in phase 1 (an
 * optional LoRA id, never a reference picture), so presets never take a vision
 * or reference slot. All presets are SFW; prompts are written in Chinese to
 * match the four-part prompt compiler.
 */
export const SHOOT_STYLE_PRESETS: readonly ShootStylePreset[] = [
  {
    id: 'realistic',
    label: '写实人像写真',
    prompt: '写实人像摄影，自然肤质与细腻皮肤纹理，真实光影层次，浅景深背景虚化，85mm 人像镜头质感，专业棚拍布光',
    negative: '塑料皮肤，过度磨皮，油画感，动漫，插画，五官扭曲',
  },
  {
    id: 'magazine',
    label: '日韩杂志画报',
    prompt: '日韩时尚杂志封面画报，清透奶油肌妆感，干净高级配色，柔和 editorial 棚灯，杂志大片构图与留白',
    negative: '廉价影楼风，厚重滤镜，过曝，低清晰度',
  },
  {
    id: 'retro-film',
    label: '复古胶片',
    prompt: '复古胶片摄影，柯达 Portra 胶片颗粒，温暖偏色与柔和暗部，自然漏光感，怀旧九十年代写真氛围',
    negative: '数码锐化，冷白数码感，塑料质感',
  },
  {
    id: 'art-25d',
    label: '2.5D 原画',
    prompt: '2.5D 半厚涂原画风格，介于写实与二次元之间的精致五官，柔和笔触与细腻色彩过渡，游戏角色立绘级完成度',
    negative: '纯平面赛璐璐，粗糙笔触，结构崩坏',
  },
  {
    id: 'anime',
    label: '日系二次元',
    prompt: '日系二次元动漫插画，干净利落的线条，清透赛璐璐上色与柔和渐变，明亮通透的眼睛高光，精致商业插画质感',
    negative: '写实照片，真人质感，脏色块，线条杂乱',
  },
  {
    id: 'shinkai',
    label: '新海诚',
    prompt: '新海诚风格动画电影画面，唯美通透的天空与云彩，戏剧性逆光与丁达尔光，高饱和清透色彩，细腻背景美术',
    negative: '灰暗色调，粗糙背景，厚重油画',
  },
  {
    id: 'bw-manga',
    label: '黑白漫画',
    prompt: '黑白漫画原稿，纯黑白无灰阶以外的色彩，利落墨线与网点纸灰阶表现，强烈黑白对比，日式青年漫画分镜张力',
    negative: '彩色，上色，彩稿',
  },
  {
    id: '3d-cg',
    label: '3D 次世代',
    prompt: '3D 次世代游戏角色渲染，虚幻引擎级 PBR 材质，高精度建模与皮肤次表面散射，电影级体积光与全局光照',
    negative: '低模多边形，手绘贴图感，2D 平面插画',
  },
  {
    id: '3d-toy',
    label: '3D 潮玩',
    prompt: '3D 潮玩手办盲盒风格，Q 版精致比例与圆润造型，哑光搪胶与高级树脂材质，柔和影棚柔光，干净纯色背景',
    negative: '写实真人，恐怖谷，尖锐棱角',
  },
  {
    id: 'cyberpunk',
    label: '赛博朋克',
    prompt: '赛博朋克未来都市氛围，霓虹灯牌青品红撞色光效，雨夜湿润反射地面，机械义体细节，电影感高反差夜景',
    negative: '明亮田园，自然 daylight，低饱和灰蒙蒙',
  },
  {
    id: 'character-sheet',
    label: '设定集立绘',
    prompt: '游戏角色设定集立绘，正面全身标准站姿，角色设计三视图排版感，服装与配饰结构细节清晰，干净浅色背景',
    negative: '复杂背景，裁切身体，夸张透视变形',
  },
  {
    id: 'none',
    label: '无预设',
    prompt: '',
    negative: '文字，水印，低画质',
  },
]

export const DEFAULT_STYLE_PRESET_ID = SHOOT_STYLE_PRESETS[0]!.id

export function stylePresetById(id: string, presets: readonly ShootStylePreset[] = SHOOT_STYLE_PRESETS): ShootStylePreset | undefined {
  return presets.find((preset) => preset.id === id)
}

/** Word bank for 随机捏人: text-only portrait descriptions when the user has no portrait picture yet. */
export const APPEARANCE_WORD_BANK = {
  faces: ['鹅蛋脸', '瓜子脸', '圆脸微带婴儿肥', '方脸轮廓分明', '心形脸', '长形脸五官舒展'],
  features: ['杏眼清澈有神', '桃花眼眼尾微挑', '丹凤眼细长冷艳', '圆眼灵动无辜', '内双眼清冷干净', '深双眼皮眼神温柔'],
  hairStyles: ['黑长直发垂至腰际', '棕色微卷中长发', '利落齐耳短发', '高马尾束发', '空气刘海锁骨发', '法式慵懒波浪卷发'],
  hairColors: ['自然黑色', '冷茶棕', '亚麻浅棕', '雾感蓝黑', '蜜糖金棕', '酒红挑染'],
  skinTones: ['冷白肤色通透', '暖白肤色细腻', '自然小麦肤色健康', '象牙白肤色柔和', '浅蜜色肌肤有光泽'],
  vibes: ['气质清冷疏离', '笑容甜美亲和', '少年感干净爽朗', '知性优雅从容', '慵懒松弛氛围感'],
} as const

export interface RandomAppearance {
  face: string
  feature: string
  hairStyle: string
  hairColor: string
  skinTone: string
  vibe: string
  /** One Chinese sentence usable as `ShootAssetRef.name` or prompt text for a text-only portrait. */
  text: string
}

function pick<T>(items: readonly T[], random: () => number): T {
  return items[Math.min(items.length - 1, Math.floor(random() * items.length))]!
}

export function randomAppearance(random: () => number = Math.random): RandomAppearance {
  const face = pick(APPEARANCE_WORD_BANK.faces, random)
  const feature = pick(APPEARANCE_WORD_BANK.features, random)
  const hairStyle = pick(APPEARANCE_WORD_BANK.hairStyles, random)
  const hairColor = pick(APPEARANCE_WORD_BANK.hairColors, random)
  const skinTone = pick(APPEARANCE_WORD_BANK.skinTones, random)
  const vibe = pick(APPEARANCE_WORD_BANK.vibes, random)
  return {
    face,
    feature,
    hairStyle,
    hairColor,
    skinTone,
    vibe,
    text: `${hairColor}${hairStyle}，${face}，${feature}，${skinTone}，${vibe}`,
  }
}
