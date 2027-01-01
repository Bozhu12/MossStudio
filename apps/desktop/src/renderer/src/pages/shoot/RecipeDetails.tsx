import { compileShootPrompt } from '@shared/shoot'
import type { ShootTask, ShootRecipe } from '@shared/shoot'
import type { Catalog, EngineFeatures } from '@shared/types'
import { dimensions, strength } from '../../lib/format'
import { resolveBundle } from '../studio/readiness'
import { clampShootStrength, editAdapterFor, preferredBundleId } from './submit'

const ROLE_LABELS: Record<'portrait' | 'outfit' | 'pose' | 'style', string> = {
  portrait: '人像',
  outfit: '服装',
  pose: '姿势',
  style: '画风样片',
}

function basename(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

/**
 * Lightweight 配方详情: what the next batch actually sends to the engine — sampling
 * parameters, size, model and the reference pictures with their roles and weight.
 * Mirrors ComboBar's expansion (first task), so photos that miss can be diagnosed
 * without guessing (ComfyUI-style visibility).
 */
export function RecipeDetails({
  recipe,
  tasks,
  features,
  catalog,
}: {
  recipe: ShootRecipe
  tasks: ShootTask[]
  features: EngineFeatures | null
  catalog: Catalog | null
}): React.JSX.Element {
  const first = tasks[0]
  if (!first) {
    return <p className="px-4 pb-3 text-caption text-ink-2">选好人像和风格后可在这里看到本次实际生效的出片参数。</p>
  }
  const compiled = compileShootPrompt(first.combo, {
    features,
    editAdapter: editAdapterFor(catalog),
    portraitStrength: recipe.portraitStrength,
    extraPrompt: recipe.extraPrompt,
  })
  const model = resolveBundle(catalog, undefined, preferredBundleId()).bundle
  // Mirror taskRequest: with visionGuidance the slider value (including > 1) is sent as weight;
  // without it only a compiled weight < 1 survives, otherwise the engine default 1 applies.
  const weight = features?.visionGuidance === true ? clampShootStrength(recipe.portraitStrength) : (compiled.visionReferences.weight ?? 1)
  const references = compiled.visionBudget

  return (
    <div className="mx-4 mb-3 rounded-lg bg-well/60 px-3.5 py-3 text-caption text-ink-2" data-testid="recipe-details">
      <div className="flex flex-wrap gap-x-5 gap-y-1.5">
        <span data-recipe-steps>步数：{first.request.steps}</span>
        <span data-recipe-cfg>CFG：{first.request.cfg}</span>
        <span data-recipe-size>尺寸：{dimensions(first.request.width, first.request.height)}</span>
        <span data-recipe-model>模型：{model?.name ?? (catalog ? '未选择模型' : '正在读取模型库…')}</span>
        <span data-recipe-profile>{first.request.steps <= 8 ? '草稿快速档' : '标准档'}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-medium text-ink">参考图（{references.length ? `共 ${references.length} 张` : '无'}）：</span>
        {references.length ? (
          references.map((item) => (
            <span
              key={`${item.role}:${item.path}`}
              className="rounded bg-panel px-1.5 py-0.5"
              data-recipe-ref={`${item.role}:${basename(item.path)}`}
            >
              {' '}
              {ROLE_LABELS[item.role]} {basename(item.path)} · 权重 {strength(weight, 'weight')}
            </span>
          ))
        ) : (
          <span>仅文字描述，不发送图像参考</span>
        )}
      </div>
      <div className="mt-1.5 space-y-0.5">
        {compiled.notes.length ? compiled.notes.map((note) => <p key={note}>· {note}</p>) : null}
        {compiled.notes.some((note) => note.includes('姿势控制暂不支持')) ? null : (
          <p>· 服装图（含人台）与姿势图默认不进参考图，服装靠名称与标签描述；姿势控制暂不支持，姿势按文字描述近似。</p>
        )}
        {tasks.length > 1 ? <p>· 以上为第 1 组的参数；本批共 {tasks.length} 组，尺寸与步数一致，参考图随组合变化。</p> : null}
      </div>
    </div>
  )
}
